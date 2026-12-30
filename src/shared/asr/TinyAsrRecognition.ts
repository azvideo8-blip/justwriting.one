import { applyAsrEvents, asrWordsToText, emptyAsrState, type AsrEvent, type AsrState } from './asrText';
import type { FromWorker, ToWorker } from './tinyasr.worker';

/**
 * Локальное распознавание (tinyasr) в обличье Web Speech API: useSpeechInput
 * ведёт сессию (стоп, отмена, уход с экрана, доставка текста) одинаково для
 * обоих движков. Звук не покидает устройство.
 *
 * Отличия от Web Speech, на которые опирается useSpeechInput:
 * - результат всегда два слота: [0] — всё закреплённое (второй проход может
 *   переписать его целиком, `replacesFinals`), [1] — черновик хвоста;
 * - сам движок сессию не обрывает: onend только после stop();
 * - abort() ничего не шлёт (так useSpeechInput и ждёт: после abort экземпляр
 *   уже не текущий или сессия отменена);
 * - stop() при первой записи ждёт загрузку модели (33 МБ), отсюда длинная
 *   страховка `stopWatchdogMs`.
 */

export const LOCAL_ASR_DOWNLOADING = 'local-asr-downloading';
/** Код ошибки: модель или wasm не загрузились. Дальше в этой вкладке — движок браузера. */
export const LOCAL_ASR_UNAVAILABLE = 'local-asr-unavailable';

interface Handlers {
  onstart: (() => void) | null;
  onresult: ((e: unknown) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

let worker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let broken = false;
// Получатель сообщений воркера — текущая запись (одна на страницу).
let owner: ((m: FromWorker) => void) | null = null;
let lastSeq = 0;
// Модель держит ~120 МБ памяти: без записи воркер живёт недолго.
const IDLE_MS = 120_000;

export function localAsrSupported(): boolean {
  return !broken && typeof window !== 'undefined'
    && typeof WebAssembly === 'object' && typeof Worker === 'function'
    && typeof AudioWorkletNode === 'function' && typeof DecompressionStream === 'function'
    && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

function getWorker(): Worker {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (!worker) {
    worker = new Worker(new URL('./tinyasr.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<FromWorker>) => fromWorker(e.data);
    worker.onerror = (e) => { e.preventDefault(); fromWorker({ type: 'error', message: e.message || 'worker' }); };
  }
  return worker;
}
// Сбой воркера гасит движок и без текущей записи: сбой при загрузке после отмены
// иначе терялся, а воркер (failed) молча глотал следующую запись (ревью 0.11.63).
function fromWorker(m: FromWorker) {
  if (m.type === 'error') {
    broken = true;
    worker?.terminate();
    worker = null;
    console.error('[tinyasr]', m.message);
  }
  owner?.(m);
}
function send(m: ToWorker, transfer: Transferable[] = []) { getWorker().postMessage(m, transfer); }
function scheduleIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { worker?.terminate(); worker = null; idleTimer = null; }, IDLE_MS);
}

function micError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'not-allowed';
  return 'audio-capture';
}

export class TinyAsrRecognition implements Handlers {
  continuous = true;
  interimResults = true;
  lang = 'ru-RU';
  readonly replacesFinals = true;
  // Остановка ждёт модель: пока она качается (36 МБ, на мобильном — минуты), страховка
  // не обрывает запись со сказанным в очереди (аудит 0.11.63); дальше — 180 с.
  get stopWatchdogMs(): number { return this.loading ? 900_000 : 180_000; }
  private loading = false;
  onstart: Handlers['onstart'] = null;
  onresult: Handlers['onresult'] = null;
  onerror: Handlers['onerror'] = null;
  onend: Handlers['onend'] = null;

  private state: AsrState = emptyAsrState();
  private mic: { stream: MediaStream; ctx: AudioContext } | null = null;
  private micClosed = false;
  private done = false;
  private seq = 0;
  private readonly route = (m: FromWorker) => this.onWorker(m);

  start(): void {
    owner = this.route;
    this.seq = ++lastSeq;
    this.done = false;
    this.micClosed = false;
    this.state = emptyAsrState();
    send({ type: 'start', lang: this.lang.toLowerCase().startsWith('ru') ? 'ru' : 'en', seq: this.seq });
    // AudioContext создаётся в том же такте, что нажатие: иначе iOS его не запустит.
    const ctx = new AudioContext();
    void navigator.mediaDevices.getUserMedia({
      // Модель учили на сыром звуке: без шумодава и автоусиления браузера.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    }).then(async (stream) => {
      this.mic = { stream, ctx };
      // Стоп или отмена, пока браузер спрашивал микрофон: он не включается.
      if (this.micClosed) { this.closeMic(); return; }
      await ctx.audioWorklet.addModule('/asr/mic-worklet.js');
      if (this.micClosed) return;
      const node = new AudioWorkletNode(ctx, 'asr-mic');
      node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (!this.micClosed) send({ type: 'audio', x: e.data }, [e.data.buffer]);
      };
      ctx.createMediaStreamSource(stream).connect(node);
      if (ctx.state === 'suspended') await ctx.resume();
      if (!this.done) this.onstart?.();
    }).catch((e: unknown) => {
      void ctx.close().catch(() => {});
      if (this.done) return;
      this.fail(micError(e));
    });
  }

  stop(): void {
    if (this.done) return;
    this.closeMic();
    send({ type: 'stop' });
  }

  abort(): void {
    if (this.done) return;
    this.done = true;
    this.closeMic();
    if (worker) send({ type: 'abort', seq: this.seq });
    if (owner === this.route) { owner = null; scheduleIdle(); }
  }

  /** @internal — сообщения воркера текущей записи. */
  onWorker(m: FromWorker): void {
    if (this.done || ('seq' in m && m.seq !== this.seq)) return;
    if (m.type === 'downloading') { this.loading = true; this.onerror?.({ error: LOCAL_ASR_DOWNLOADING }); }
    else if (m.type === 'ready') this.loading = false;
    else if (m.type === 'events') this.publish(m.ev);
    else if (m.type === 'stopped') {
      this.publish(m.ev);
      this.done = true;
      owner = null;
      scheduleIdle();
      this.onend?.();
    } else if (m.type === 'error') this.fail(LOCAL_ASR_UNAVAILABLE);
  }

  private publish(ev: AsrEvent[]) {
    if (!ev.length) return;
    this.state = applyAsrEvents(this.state, ev);
    const results = [
      { isFinal: true, 0: { transcript: asrWordsToText(this.state.committed) } },
      { isFinal: false, 0: { transcript: asrWordsToText(this.state.pending) } },
    ];
    this.onresult?.({ resultIndex: 0, results: Object.assign(results, { length: 2 }) });
  }

  private fail(code: string) {
    this.closeMic();
    this.done = true;
    if (owner === this.route) { owner = null; if (worker) scheduleIdle(); }
    this.onerror?.({ error: code });
    this.onend?.();
  }

  private closeMic() {
    this.micClosed = true;
    const m = this.mic;
    this.mic = null;
    m?.stream.getTracks().forEach(t => t.stop());
    void m?.ctx.close().catch(() => {});
  }
}
