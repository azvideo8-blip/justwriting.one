// Аудит 09.12, область 5: отказ поставщика «лимит ключа» (403 + quota в теле) —
// вызываемый путь называет его UPSTREAM_QUOTA, потоковый (/api/chat) — UPSTREAM_ERROR.
// Настоящий SDK `ai`; мокаются край: БД-контекст, сессия, fetch поставщика.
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

// Тело отказа как у OpenRouter при исчерпанном лимите ключа.
const KEY_LIMIT_BODY = JSON.stringify({ error: { message: 'Key limit exceeded (total limit). MARKER_DAILY_B5', code: 403 } });
vi.stubGlobal('fetch', vi.fn(async () => new Response(KEY_LIMIT_BODY, { status: 403, headers: { 'Content-Type': 'application/json' } })));

import { handleChat } from '../chat';
import { providerAiError } from '../ai/pure';
import { mapAIError } from '../../src/features/ai/services/AIService';

class FakeReq extends EventEmitter {
  method = 'POST';
  constructor(body: unknown) { super(); setTimeout(() => { this.emit('data', Buffer.from(JSON.stringify(body))); this.emit('end'); }, 0); }
}
class FakeRes extends EventEmitter {
  headersSent = false; statusCode = 0; body = ''; destroyed = false; writableEnded = false;
  setHeader() {}
  writeHead(code: number) { this.statusCode = code; this.headersSent = true; return this; }
  write(chunk: string | Uint8Array) { this.body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'); return true; }
  end(chunk?: string) { if (chunk) this.body += chunk; this.writableEnded = true; this.emit('close'); }
}
const body = (reasoning: boolean) => ({ personaId: 'cbt', reasoning, messages: [{ role: 'user', content: 'MARKER_DAILY_B5 немного текста про день для валидации.' }] });

describe('B5 audit: 403 «лимит ключа» на двух входах', () => {
  it('контроль: вызываемый путь (provider.ts → providerAiError → mapAIError) — UPSTREAM_QUOTA', () => {
    // provider.ts:212 + quotaHint: `OpenRouter 403 quota`
    const refusal = providerAiError(new Error('OpenRouter 403 quota'), 'AI request failed.');
    const clientSees = mapAIError(Object.assign(new Error(refusal.message), { code: refusal.code, status: 429 }));
    expect(clientSees).toBe('UPSTREAM_QUOTA');
  });

  for (const reasoning of [false, true]) {
    it(`потоковый путь (${reasoning ? 'рассуждения' : 'обычный'}) — тот же отказ назван UPSTREAM_QUOTA`, async () => {
      const res = new FakeRes();
      await handleChat(new FakeReq(body(reasoning)) as unknown as IncomingMessage, res as unknown as ServerResponse);
      expect(res.statusCode).toBe(502);
      expect(JSON.parse(res.body).error.code, `тело: ${res.body}`).toBe('UPSTREAM_QUOTA');
    });
  }
});
