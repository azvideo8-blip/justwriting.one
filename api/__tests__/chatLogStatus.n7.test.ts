// Аудит 09.12, область 5: после Н-4 (03.12) строка журнала обрыва несёт name=, но не статус
// поставщика — 402 (кончились средства) и 502 (поставщик лёг) в журнале неотличимы.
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
vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'MARKER_DAILY_B5 insufficient credits', code: 402 } }), { status: 402, headers: { 'Content-Type': 'application/json' } })));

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

describe('B5 audit: статус поставщика в журнале обычного чата', () => {
  it('402 до ответа: строка журнала несёт status=402', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    const res = new FakeRes();
    await handleChat(new FakeReq({ personaId: 'cbt', messages: [{ role: 'user', content: 'MARKER_DAILY_B5 текст про день' }] }) as unknown as IncomingMessage, res as unknown as ServerResponse);
    spy.mockRestore();
    expect(JSON.parse(res.body).error.code).toBe('UPSTREAM_QUOTA');
    const line = lines.find(l => l.includes('provider failed before response'));
    expect(lines.join('\n')).not.toContain('MARKER_DAILY_B5');
    expect(line, `строки: ${JSON.stringify(lines)}`).toMatch(/status=402/);
  });
});
