// Аудит 03.12, область 7 (Н-2; мутация — install без стартового набора — красный): офлайн-запуск после выкатки. Настоящий public/sw.js
// двух версий (прежняя и текущая) над одним общим CacheStorage с честной
// семантикой (open/put/match по всем кэшам/keys/delete). Подменены только сеть и self.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const SRC = readFileSync(resolve('public/sw.js'), 'utf8');
const ORIGIN = 'https://justwriting.ru';
const NEW_HTML = '<!doctype html><script type="module" src="/assets/index-NEW.js"></script>';

function makeCacheStorage() {
  const store = new Map<string, Map<string, Response>>();
  const key = (r: unknown) => new URL(typeof r === 'string' ? r : (r as { url: string }).url, ORIGIN).href;
  const openSync = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name)!;
    return {
      match: async (r: unknown) => m.get(key(r))?.clone(),
      put: async (r: unknown, res: Response) => { m.set(key(r), res); },
      add: async (u: string) => { m.set(key(u), await net(u)); },
      keys: async () => [...m.keys()].map(url => ({ url })),
      delete: async (r: unknown) => m.delete(key(r)),
    };
  };
  return {
    store,
    api: {
      open: async (n: string) => openSync(n),
      match: async (r: unknown) => { for (const m of store.values()) { const hit = m.get(key(r)); if (hit) return hit.clone(); } return undefined; },
      keys: async () => [...store.keys()],
      delete: async (n: string) => store.delete(n),
    },
  };
}

let online = true;
async function net(u: unknown): Promise<Response> {
  if (!online) throw new TypeError('Failed to fetch');
  const url = typeof u === 'string' ? u : (u as { url: string }).url;
  const path = new URL(url, ORIGIN).pathname;
  if (path === '/' || path === '/index.html') return new Response(NEW_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } });
  return new Response(`// ${path}`, { status: 200, headers: { 'Content-Type': 'text/javascript' } });
}

function bootWorker(src: string, caches: unknown) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const self = {
    addEventListener: (t: string, cb: (e: unknown) => void) => { listeners[t] = cb; },
    location: { origin: ORIGIN },
    clients: { claim: () => undefined },
    skipWaiting: () => undefined,
  };
  new Function('self', 'caches', 'fetch', 'URL', src)(self, caches, net, URL);
  const lifecycle = async (type: 'install' | 'activate') => {
    let p: Promise<unknown> = Promise.resolve();
    listeners[type]!({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
  };
  const fetchVia = async (path: string, mode: 'navigate' | 'no-cors') => {
    let r: Promise<Response> | undefined;
    listeners.fetch!({
      request: { url: `${ORIGIN}${path}`, mode, destination: mode === 'navigate' ? 'document' : 'script', method: 'GET' },
      respondWith: (x: Promise<Response>) => { r = x; },
    });
    const res = await r!;
    await new Promise(res2 => setTimeout(res2, 0)); // фоновые put воркера
    return res;
  };
  return { lifecycle, fetchVia };
}

describe('W7-B: выкатка стирает загруженную оболочку', () => {
  it('после первого открытия новой версии приложение запускается офлайн', async () => {
    const { api } = makeCacheStorage();
    // Вчера: стоит воркер прежней версии.
    const OLD = SRC.replace(/const CACHE_VERSION = '[^']+'/, "const CACHE_VERSION = 'v-old'");
    const oldSw = bootWorker(OLD, api);
    await oldSw.lifecycle('install');
    await oldSw.lifecycle('activate');

    // Сегодня, онлайн: страница новой версии грузится ещё через прежний воркер
    // (он контролирует вкладку), её точка входа ложится в кэш прежней версии.
    online = true;
    await oldSw.fetchVia('/', 'navigate');
    expect((await oldSw.fetchVia('/assets/index-NEW.js', 'no-cors')).ok).toBe(true);

    // Браузер нашёл новый sw.js: install → skipWaiting → activate (сносит прежние jw-*).
    const newSw = bootWorker(SRC, api);
    await newSw.lifecycle('install');
    await newSw.lifecycle('activate');

    // Вечером без сети человек открывает приложение.
    online = false;
    const shell = await newSw.fetchVia('/', 'navigate');
    expect(await shell.text()).toContain('/assets/index-NEW.js'); // оболочка новая — на месте
    const entry = await newSw.fetchVia('/assets/index-NEW.js', 'no-cors');
    expect(entry.type, 'точка входа, на которую ссылается оболочка, должна быть в кэше').not.toBe('error'); 
  });
});
