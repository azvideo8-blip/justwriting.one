// Дейлик 09.12-2: Н-3 — тело 4xx ветки рассуждений читалось без срока (заголовки без тела
// держали запрос до ухода клиента); Nit — 504 при сбое запроса без теста на [chat-end].
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../postgresAiContext', () => ({
  postgresAiContext: {
    checkAndIncrementLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-09' }),
    checkAndIncrementBulkLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-09' }),
    refundDailyLimit: vi.fn().mockResolvedValue(undefined),
    refundBulkLimit: vi.fn().mockResolvedValue(undefined),
    refundGlobalRequest: vi.fn().mockResolvedValue(undefined),
    resetCooldown: vi.fn().mockResolvedValue(undefined),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    tryReserveGlobalRequest: vi.fn().mockResolvedValue({ date: '2026-12-09', shardId: '0', allowance: 8192 }),
    getDailyLimitCount: vi.fn().mockResolvedValue({ used: 1, reasoningUsed: 0, date: '2026-12-09' }),
    getUserDailyLimit: vi.fn(),
    isAdmin: vi.fn().mockResolvedValue(false),
    readIsAdmin: vi.fn().mockResolvedValue(false),
    checkDailyLimit: vi.fn(),
    getAiConsent: vi.fn().mockResolvedValue({ granted: true }),
    getIndexingConsent: vi.fn().mockResolvedValue({ granted: true }),
  },
}));
vi.mock('../auth', () => ({ requireSession: vi.fn(async () => ({ uid: 'u_audit_b5' })) }));
process.env.OPENROUTER_API_KEY = 'test-key';

import { handleChat } from '../chat';

class FakeReq extends EventEmitter {
  method = 'POST';
  constructor(body: unknown) { super(); setTimeout(() => { this.emit('data', Buffer.from(JSON.stringify(body))); this.emit('end'); }, 0); }
}
class FakeRes extends EventEmitter {
  headersSent = false; statusCode = 0; body = ''; destroyed = false; writableEnded = false;
  setHeader() {}
  writeHead(code: number) { this.statusCode = code; this.headersSent = true; return this; }
  write(chunk: string | Uint8Array) { this.body += String(chunk); return true; }
  end(chunk?: string) { if (chunk) this.body += chunk; this.writableEnded = true; this.emit('close'); }
}

describe('ветка рассуждений: отказ поставщика до ответа', () => {
  // Мутация: clearTimeout до upstream.text() (как было) — красный: ответа нет.
  it('4xx с заголовками без тела — срок 120 с закрывает запрос, 502', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) { init.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); },
      });
      return new Response(body, { status: 403 });
    }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = new FakeRes();
    void handleChat(new FakeReq({ personaId: 'cbt', reasoning: true, messages: [{ role: 'user', content: 'текст' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(120_001);
    await vi.advanceTimersByTimeAsync(10);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(res.statusCode).toBe(502);
  });

  // Мутация: убрать endEarly() в ветке сбоя fetch — красный.
  it('сбой самого запроса (504) — одна строка [chat-end] provider_error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const infos: string[] = [];
    const spy = vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => { infos.push(a.map(String).join(' ')); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = new FakeRes();
    await handleChat(new FakeReq({ personaId: 'cbt', reasoning: true, messages: [{ role: 'user', content: 'текст' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
    spy.mockRestore();
    vi.unstubAllGlobals();
    expect(res.statusCode).toBe(504);
    const lines = infos.filter(l => l.includes('[chat-end]'));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain('"finish":"provider_error"');
  });
});
