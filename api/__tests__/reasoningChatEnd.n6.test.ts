// Аудит 09.12, область 5: ветка рассуждений — отказ поставщика ДО ответа (402/500/обрыв запроса)
// не пишет строку [chat-end]; обычная ветка пишет finish=provider_error (дейлик 07.12, DR-8).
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

describe('B5 audit: [chat-end] у отказа поставщика в ветке рассуждений', () => {
  for (const status of [402, 500]) {
    it(`рассуждения, поставщик ответил ${status} до ответа → одна строка [chat-end] finish=provider_error`, async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('эхо MARKER_DAILY_B5', { status })));
      const infos: string[] = [];
      const spy = vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => { infos.push(a.map(String).join(' ')); });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = new FakeRes();
      await handleChat(new FakeReq({ personaId: 'cbt', reasoning: true, messages: [{ role: 'user', content: 'MARKER_DAILY_B5 текст' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
      spy.mockRestore();
      vi.unstubAllGlobals();
      expect(res.statusCode).toBe(502);
      const lines = infos.filter(l => l.includes('[chat-end]'));
      expect(lines.length, `строк [chat-end]: ${lines.length}`).toBe(1);
      expect(lines[0]).toContain('"finish":"provider_error"');
    });
  }
});
