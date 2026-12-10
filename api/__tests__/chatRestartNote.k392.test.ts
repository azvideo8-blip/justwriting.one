// К39-2 (журнал 09.12 07:34:45 UTC): выкатка перезапустила сервер посреди ответа
// Транзактного аналитика — поток закрылся как штатный конец, клиент сохранил
// огрызок без пометки. SIGTERM → endLiveStreams: живой поток получает строку
// обрыва и закрывается; в обеих ветках (обычная и рассуждения). Синтетика.
// Мутации: не звать trackLiveStream в обычной ветке — красный первый; в ветке
// рассуждений — красный второй; endLiveStreams без res.write — красные оба.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'node:http';

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: streamTextMock.mockImplementation(() => ({ pipeTextStreamToResponse: vi.fn() })) };
});

vi.mock('../postgresAiContext', () => ({
  postgresAiContext: {
    checkAndIncrementLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-10-11' }),
    checkAndIncrementBulkLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-10-11' }),
    refundDailyLimit: vi.fn().mockResolvedValue(undefined),
    refundBulkLimit: vi.fn().mockResolvedValue(undefined),
    refundGlobalRequest: vi.fn().mockResolvedValue(undefined),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    tryReserveGlobalRequest: vi.fn().mockResolvedValue({ date: '2026-10-11', shardId: '0', allowance: 8192 }),
    getDailyLimitCount: vi.fn(),
    getUserDailyLimit: vi.fn(),
    isAdmin: vi.fn(),
    checkDailyLimit: vi.fn(),
    getAiConsent: vi.fn().mockResolvedValue({ granted: true }),
    getIndexingConsent: vi.fn().mockResolvedValue({ granted: true }),
  },
}));

vi.mock('../auth', () => ({ requireSession: vi.fn(async () => ({ uid: 'u_k392' })) }));

class FakeReq extends EventEmitter {
  method = 'POST';
  constructor(body: unknown) {
    super();
    setTimeout(() => {
      this.emit('data', Buffer.from(JSON.stringify(body)));
      this.emit('end');
    }, 0);
  }
}

class FakeRes extends EventEmitter {
  headersSent = false;
  statusCode = 0;
  body = '';
  destroyed = false;
  ended = false;
  writableEnded = false;
  writeHead(code: number) { this.statusCode = code; this.headersSent = true; return this; }
  write(chunk: string | Uint8Array) { this.body += String(chunk); return true; }
  end(chunk?: string) { if (chunk) this.body += String(chunk); this.ended = true; this.writableEnded = true; this.emit('close'); }
}


const PART = 'Это разные вещи, но связаны одним и тем же — тем, дойдёт ли «нужный';

process.env.OPENROUTER_API_KEY = 'test-key';
import { handleChat, endLiveStreams, STREAM_RESTART_NOTE } from '../chat';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  // Обычная ветка: первый кусок пришёл, второй не придёт никогда (сервер умирает раньше).
  let first = true;
  streamTextMock.mockImplementation(() => ({
    textStream: {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (first) { first = false; return Promise.resolve({ done: false, value: PART }); }
          return new Promise(() => {});
        },
      }),
    },
    pipeTextStreamToResponse: vi.fn(),
  }));
  // Ветка рассуждений: один SSE-кусок, поток не закрывается.
  // Как настоящий fetch: отмена запроса обрывает чтение тела.
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => new Response(new ReadableStream<Uint8Array>({
    start(c) {
      const frame = (delta: object) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      c.enqueue(frame({ reasoning: 'Думаю.' }));
      c.enqueue(frame({ content: PART }));
      init?.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
    },
  }), { status: 200 })));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let ends: string[] = [];
async function cutMidAnswer(extra: Record<string, unknown>): Promise<FakeRes> {
  ends = [];
  vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => { const l = a.map(String).join(' '); if (l.includes('[chat-end]')) ends.push(l); });
  const res = new FakeRes();
  const done = handleChat(
    new FakeReq({ personaId: 'ta', messages: [{ role: 'user', content: 'Что тут откликается?' }], ...extra }) as unknown as IncomingMessage,
    res as unknown as ServerResponse,
  );
  await vi.waitFor(() => expect(res.body).toContain('нужный'));
  endLiveStreams();
  await done;
  return res;
}

describe('К39-2: остановка сервера посреди ответа', () => {
  it('обычная ветка: ответ закрыт строкой обрыва', async () => {
    const res = await cutMidAnswer({});
    expect(res.ended).toBe(true);
    expect(res.body.endsWith(STREAM_RESTART_NOTE)).toBe(true);
    // Ревью 0.11.47: в журнале — перезапуск, не уход клиента. Мутация: не класть res в
    // restartedStreams (или не передавать serverRestart в ветке) — красный.
    expect(ends).toHaveLength(1);
    expect(ends[0]).toContain('"finish":"server_restart"');
  });

  it('ветка рассуждений: ответ закрыт строкой обрыва', async () => {
    const res = await cutMidAnswer({ reasoning: true });
    expect(res.ended).toBe(true);
    expect(res.body.endsWith(STREAM_RESTART_NOTE)).toBe(true);
    // Ревью 0.11.47: в журнале — перезапуск, не уход клиента. Мутация: не класть res в
    // restartedStreams (или не передавать serverRestart в ветке) — красный.
    expect(ends).toHaveLength(1);
    expect(ends[0]).toContain('"finish":"server_restart"');
  });
});

// Выжившая мутация дейлика 09.12-3: endLiveStreams без abort() — тесты выше зелёные,
// потому что FakeRes.end() сразу шлёт 'close', а 'close' и так отменяет запрос. У
// настоящего сокета 'close' может прийти позже (или не прийти до выхода процесса) —
// тогда запрос к поставщику отменяет только abort(). Мутация: убрать abort() — красный.
class SlowCloseRes extends FakeRes {
  override end(chunk?: string) { if (chunk) this.body += String(chunk); this.ended = true; this.writableEnded = true; }
}
describe('К39-2: остановка отменяет запрос к поставщику и без close', () => {
  it('ветка рассуждений: signal запроса отменён сразу', async () => {
    const res = new SlowCloseRes();
    void handleChat(
      new FakeReq({ personaId: 'ta', messages: [{ role: 'user', content: 'Что тут откликается?' }], reasoning: true }) as unknown as IncomingMessage,
      res as unknown as ServerResponse,
    );
    await vi.waitFor(() => expect(res.body).toContain('нужный'));
    const signal = (vi.mocked(fetch).mock.calls.at(-1)?.[1] as { signal?: AbortSignal } | undefined)?.signal;
    expect(signal?.aborted).toBe(false);
    endLiveStreams();
    expect(signal?.aborted).toBe(true);
  });
});
