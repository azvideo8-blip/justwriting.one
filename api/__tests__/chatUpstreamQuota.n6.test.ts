import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../postgresAiContext', () => ({
  postgresAiContext: {
    checkAndIncrementLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-08-20' }),
    checkAndIncrementBulkLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-08-20' }),
    refundDailyLimit: vi.fn().mockResolvedValue(undefined),
    refundBulkLimit: vi.fn().mockResolvedValue(undefined),
    refundGlobalRequest: vi.fn().mockResolvedValue(undefined),
    resetCooldown: vi.fn().mockResolvedValue(undefined),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    tryReserveGlobalRequest: vi.fn().mockResolvedValue({ date: '2026-08-20', shardId: '0', allowance: 8192 }),
    getDailyLimitCount: vi.fn(),
    getUserDailyLimit: vi.fn(),
    isAdmin: vi.fn(),
    checkDailyLimit: vi.fn(),
    getAiConsent: vi.fn().mockResolvedValue({ granted: true }),
    getIndexingConsent: vi.fn().mockResolvedValue({ granted: true }),
  },
}));

vi.mock('../auth', () => ({
  requireSession: vi.fn(async () => ({ uid: 'u_err1' })),
}));

// Хвост Н-6 (0.11.42): отказ поставщика по оплате (402) на потоковом пути уходил
// безымянным 502 UPSTREAM_ERROR — человек читал «модель не отвечает». Мутации (каждая —
// красный): в upstreamFailureCode вернуть всегда 'UPSTREAM_ERROR'; снять код в onError
// (случай «onError»); снять код в catch первого куска (случай «без onError»).
let mode: { err: unknown; viaOnError: boolean } = { err: null, viaOnError: true };

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    streamText: vi.fn((opts: { onError?: (e: { error: unknown }) => Promise<void> }) => ({
      // eslint-disable-next-line require-yield -- поток падает до первого куска
      textStream: (async function* () {
        await new Promise((r) => setTimeout(r, 5));
        if (mode.viaOnError && opts.onError) await opts.onError({ error: mode.err });
        throw mode.err;
      })(),
    })),
  };
});

process.env.OPENROUTER_API_KEY = 'test-key';

import { APICallError, RetryError } from 'ai';
import { handleChat } from '../chat';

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
  writeHead(code: number) {
    this.statusCode = code;
    this.headersSent = true;
    return this;
  }
  write(chunk: string | Uint8Array) {
    this.body += String(chunk);
    return true;
  }
  end(chunk?: string) {
    if (chunk) this.body += chunk;
    this.emit('close');
  }
}

const callErr = (statusCode: number) => new APICallError({
  message: `provider ${statusCode}`, url: 'https://provider.invalid/chat/completions',
  requestBodyValues: {}, statusCode, isRetryable: false,
});

async function run(): Promise<FakeRes> {
  const res = new FakeRes();
  await handleChat(new FakeReq({ personaId: 'cbt', messages: [{ role: 'user', content: 'Привет' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
  return res;
}

describe('потоковый чат: 402 поставщика назван UPSTREAM_QUOTA', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  for (const viaOnError of [true, false]) {
    it(`402 до первого слова (${viaOnError ? 'onError' : 'без onError'}) — UPSTREAM_QUOTA`, async () => {
      mode = { err: callErr(402), viaOnError };
      const infos: string[] = [];
      const info = vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => { infos.push(a.map(String).join(' ')); });
      const res = await run();
      info.mockRestore();
      expect(res.statusCode).toBe(502);
      expect(JSON.parse(res.body).error.code).toBe('UPSTREAM_QUOTA');
      // Дейлик 07.12: строка хода пишется до ответа — иначе end() → 'close' → «ушёл клиент».
      // Мутация: снять endChat перед sendError в onError — красный (случай onError).
      expect(infos.find(l => l.includes('[chat-end]')), 'отказ поставщика записан уходом клиента').toContain('"finish":"provider_error"');
    });
  }

  it('402 после повторов SDK (RetryError.lastError) — UPSTREAM_QUOTA', async () => {
    const last = callErr(402);
    mode = { err: new RetryError({ message: 'retries', reason: 'maxRetriesExceeded', errors: [last] }), viaOnError: true };
    expect(JSON.parse((await run()).body).error.code).toBe('UPSTREAM_QUOTA');
  });

  it('ход мысли: поставщик ответил 402 — UPSTREAM_QUOTA, 500 — UPSTREAM_ERROR', async () => {
    for (const [status, code] of [[402, 'UPSTREAM_QUOTA'], [500, 'UPSTREAM_ERROR']] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('эхо запроса', { status })));
      const res = new FakeRes();
      await handleChat(new FakeReq({ personaId: 'cbt', reasoning: true, messages: [{ role: 'user', content: 'Привет' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
      vi.unstubAllGlobals();
      expect(res.statusCode).toBe(502);
      expect(JSON.parse(res.body).error.code).toBe(code);
    }
  });

  it('500 поставщика — по-прежнему UPSTREAM_ERROR', async () => {
    mode = { err: callErr(500), viaOnError: true };
    expect(JSON.parse((await run()).body).error.code).toBe('UPSTREAM_ERROR');
  });
});
