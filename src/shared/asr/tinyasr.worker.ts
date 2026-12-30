// Воркер локального распознавания: tinyasr (WebAssembly, один поток), одна
// модель на жизнь воркера, одна сессия на запись. Логика сессии (потоковый
// проход, повторное декодирование, Silero VAD, конец фразы) — в библиотеке;
// здесь только байты и JSON. Звук и текст из воркера никуда не уходят.
//
// Wasm компилируется здесь, а не на странице: CSP страницы (`script-src 'self'`)
// запрещает компиляцию, а воркер из /assets/ получает свою политику из своего
// ответа, где CSP нет (deploy/nginx.conf, location /assets/).

import { looksLikeAsrFile, type AsrEvent } from './asrText';

interface Ex {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(m: number, mn: number, v: number, vn: number, err: number, errn: number): number;
  tinyasr_set_para(m: number, p: number, pn: number, err: number, errn: number): void;
  tinyasr_clock(): number;
  tinyasr_session_new(m: number, lang: number, clock: number, beam: number, flags: number, err: number, errn: number): number;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_free(s: number): void;
}

export type ToWorker =
  | { type: 'start'; lang: string; seq: number }
  | { type: 'audio'; x: Float32Array }
  | { type: 'stop' }
  | { type: 'abort'; seq: number };

export type FromWorker =
  | { type: 'downloading' }
  | { type: 'ready' }
  | { type: 'events'; ev: AsrEvent[]; seq: number }
  | { type: 'stopped'; ev: AsrEvent[]; seq: number }
  | { type: 'error'; message: string };

const BASE = '/asr/';
// Имя кэша несёт версию файлов: другая версия — другое имя, старое удаляется.
// Префикс не `jw-`: sw.js при активации чистит свои кэши по этому префиксу, и
// 33 МБ скачивались бы заново после каждого выпуска.
const CACHE = 'asr-c2e03f2';
// Жадный проход (как в демо): beam 4 в wasm медленнее на ~20 %.
const BEAM = 1;

const scope = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};
const post = (m: FromWorker) => scope.postMessage(m);

let x: Ex | null = null;
let model = 0;
let session = 0;
// Номер записи на странице: события прежней записи новая не принимает.
let seq = 0;

const mem = () => new Uint8Array(x!.memory.buffer);
function put(b: Uint8Array): [number, number] {
  const p = x!.tinyasr_alloc(b.length);
  mem().set(b, p);
  return [p, b.length];
}
function str(p: number): string {
  if (!p) return '';
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
function events(p: number): AsrEvent[] {
  const s = str(p);
  return s ? JSON.parse(s) as AsrEvent[] : [];
}

let announced = false;
async function file(name: string): Promise<ArrayBuffer> {
  const url = BASE + name;
  let cache: Cache | null = null;
  try { cache = await caches.open(CACHE); } catch { /* приватный режим: качаем каждый раз */ }
  const hit = await cache?.match(url);
  if (hit) return hit.arrayBuffer();
  if (!announced) { announced = true; post({ type: 'downloading' }); }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  const buf = await res.arrayBuffer();
  if (!looksLikeAsrFile(name, buf, res.headers.get('content-type'))) throw new Error(`${name}: не файл движка`);
  await cache?.put(url, new Response(buf.slice(0))).catch(() => { /* квота: в следующий раз скачаем снова */ });
  return buf;
}
async function gunzip(buf: ArrayBuffer): Promise<Uint8Array> {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  // Сервер мог уже распаковать (Content-Encoding) — тогда как есть.
  if (b[0] !== 0x1f || b[1] !== 0x8b) return new Uint8Array(buf);
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

async function boot(): Promise<void> {
  if (x) return;
  void caches.keys().then(keys => keys.filter(k => k.startsWith('asr-') && k !== CACHE).forEach(k => void caches.delete(k))).catch(() => {});
  const relaxed = await file('tinyasr-relaxed.wasm').catch(() => null);
  const wasm = relaxed && WebAssembly.validate(relaxed) ? relaxed : await file('tinyasr.wasm');
  const [m, vad, para] = await Promise.all([
    file('en-ru-uk.tzf.gz').then(gunzip),
    file('silero_vad.onnx.gz').then(gunzip),
    file('tinypar.tpar.gz').then(gunzip),
  ]);
  const ex = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now: () => performance.now() / 1000 } }).exports as unknown as Ex;
  x = ex;
  const a = put(m), v = put(vad), err = ex.tinyasr_alloc(256);
  mem()[err] = 0;
  const loaded = ex.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
  ex.tinyasr_dealloc(a[0], a[1]); ex.tinyasr_dealloc(v[0], v[1]);
  const e = str(err);
  ex.tinyasr_dealloc(err, 256);
  if (!loaded) { x = null; throw new Error(e || 'tinyasr_load'); }
  const pb = put(para), pe = ex.tinyasr_alloc(256);
  ex.tinyasr_set_para(loaded, pb[0], pb[1], pe, 256);
  ex.tinyasr_dealloc(pb[0], pb[1]); ex.tinyasr_dealloc(pe, 256);
  model = loaded;
  post({ type: 'ready' });
}

function startSession(lang: string): void {
  const ex = x!;
  const l = put(new TextEncoder().encode(lang + '\0')), err = ex.tinyasr_alloc(512);
  mem()[err] = 0;
  const s = ex.tinyasr_session_new(model, l[0], ex.tinyasr_clock(), BEAM, 0, err, 512);
  const e = str(err);
  ex.tinyasr_dealloc(l[0], l[1]); ex.tinyasr_dealloc(err, 512);
  if (!s) throw new Error(e || 'tinyasr_session_new');
  session = s;
}

function push(a: Float32Array): AsrEvent[] {
  const ex = x!;
  const p = ex.tinyasr_alloc(a.length * 4);
  new Float32Array(ex.memory.buffer, p, a.length).set(a);
  try { return events(ex.tinyasr_session_push(session, p, a.length)); } finally { ex.tinyasr_dealloc(p, a.length * 4); }
}

function endSession(finish: boolean): AsrEvent[] {
  if (!session) return [];
  const ev = finish ? events(x!.tinyasr_session_finish(session)) : [];
  x!.tinyasr_session_free(session);
  session = 0;
  return ev;
}

// Сообщения строго по очереди: звук, пришедший пока качается модель, ждёт её
// здесь и не теряется (человек говорит с первой секунды).
let queue: Promise<void> = Promise.resolve();
let failed = false;
scope.onmessage = (e) => {
  const m = e.data;
  queue = queue.then(async () => {
    if (failed) return;
    try {
      if (m.type === 'start') { await boot(); endSession(false); seq = m.seq; startSession(m.lang); }
      else if (m.type === 'audio') { if (session) { const ev = push(m.x); if (ev.length) post({ type: 'events', ev, seq }); } }
      else if (m.type === 'stop') post({ type: 'stopped', ev: endSession(true), seq });
      else if (m.seq === seq) endSession(false);
    } catch (err) {
      failed = true;
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  });
};
