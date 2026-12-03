// Аудит 03.12, область 5 (Н-1, Н-4): обрыв поставщика посреди ОБЫЧНОГО (не рассуждающего) хода.
// DA-18 обещает пометку STREAM_BROKEN_NOTE в конце ответа; тест DA-18 есть только у ветки рассуждений.
// Мутации: условие пометки вернуть к `timedOut` — красный тест 1; печатать safeErrorShape(события) — красный тест 2.
// Настоящий SDK `ai` (streamText не мокается), мокаются только край: БД-контекст, сессия, fetch.
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../postgresAiContext', () => ({
  postgresAiContext: {
    checkAndIncrementLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-03' }),
    checkAndIncrementBulkLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-03' }),
    refundDailyLimit: vi.fn().mockResolvedValue(undefined),
    refundBulkLimit: vi.fn().mockResolvedValue(undefined),
    refundGlobalRequest: vi.fn().mockResolvedValue(undefined),
    resetCooldown: vi.fn().mockResolvedValue(undefined),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    tryReserveGlobalRequest: vi.fn().mockResolvedValue({ date: '2026-12-03', shardId: '0', allowance: 8192 }),
    getDailyLimitCount: vi.fn().mockResolvedValue({ used: 1, reasoningUsed: 0, date: '2026-12-03' }),
    getUserDailyLimit: vi.fn(),
    isAdmin: vi.fn().mockResolvedValue(false),
    checkDailyLimit: vi.fn(),
    getAiConsent: vi.fn().mockResolvedValue({ granted: true }),
    getIndexingConsent: vi.fn().mockResolvedValue({ granted: true }),
  },
}));
vi.mock('../auth', () => ({ requireSession: vi.fn(async () => ({ uid: 'u_audit_a5' })) }));
process.env.OPENROUTER_API_KEY = 'test-key';

const enc = new TextEncoder();
const frame = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
  start(c) {
    c.enqueue(enc.encode(frame({ id: 'x', choices: [{ index: 0, delta: { content: 'MARKER_A5_Начало ответа, ' } }] })));
    c.enqueue(enc.encode(frame({ id: 'x', choices: [{ index: 0, delta: { content: 'и он оборвётся' } }] })));
    // Поставщик (OpenRouter/RouterAI) сообщает сбой посреди потока кадром с `error`.
    c.enqueue(enc.encode(frame({ error: { message: 'upstream died', code: 502 } })));
    c.close();
  },
}), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })));

import { handleChat, STREAM_BROKEN_NOTE } from '../chat';

class FakeReq extends EventEmitter {
  method = 'POST';
  constructor(body: unknown) {
    super();
    setTimeout(() => { this.emit('data', Buffer.from(JSON.stringify(body))); this.emit('end'); }, 0);
  }
}
class FakeRes extends EventEmitter {
  headersSent = false; statusCode = 0; body = ''; destroyed = false; writableEnded = false;
  setHeader() {}
  writeHead(code: number) { this.statusCode = code; this.headersSent = true; return this; }
  write(chunk: string | Uint8Array) { this.body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'); return true; }
  end(chunk?: string) { if (chunk) this.body += chunk; this.writableEnded = true; this.emit('close'); }
}

describe('A5 audit: обрыв поставщика посреди обычного хода', () => {
  it('ответ, оборванный поставщиком, заканчивается пометкой STREAM_BROKEN_NOTE (как в ветке рассуждений)', async () => {
    const res = new FakeRes();
    const body = { personaId: 'cbt', messages: [{ role: 'user', content: 'Немного текста про день, достаточно длинного для валидации.' }] };
    await handleChat(new FakeReq(body) as unknown as IncomingMessage, res as unknown as ServerResponse);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('MARKER_A5_Начало ответа');
    expect(res.body.endsWith(STREAM_BROKEN_NOTE), `тело: ${JSON.stringify(res.body)}`).toBe(true);
  });

  // Нит: SDK зовёт onError с событием `{ error }`, а chat.ts печатает safeErrorShape(события) — форма пустая.
  it('строка журнала об обрыве несёт форму ошибки (name=/code=/status=), а не пустоту', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = new FakeRes();
    const body = { personaId: 'cbt', messages: [{ role: 'user', content: 'Немного текста про день, достаточно длинного для валидации.' }] };
    await handleChat(new FakeReq(body) as unknown as IncomingMessage, res as unknown as ServerResponse);
    const line = spy.mock.calls.find(c => String(c[0]).includes('streamText failed'));
    spy.mockRestore();
    expect(line, 'строка [api/chat] streamText failed есть').toBeDefined();
    expect(String(line![1]), `форма: ${JSON.stringify(line![1])}`).toMatch(/name=|code=|status=/);
  });
});
