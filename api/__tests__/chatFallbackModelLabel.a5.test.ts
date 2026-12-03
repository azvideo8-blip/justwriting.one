// Аудит 03.12, область 5 (Н-2; мутация — вернуть model: activeModel — красный): медленная основная модель → тот же ход уходит запасной модели
// (chatSlowFallback, 12 с), но учёт расхода (ai_usage_calls.model) пишет основную.
// Настоящий SDK и настоящая обёртка fetch; мокаются край: БД-контекст, сессия, fetch поставщика.
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

// vi.hoisted: модели читаются при импорте chat.ts, а импорты поднимаются выше присваиваний.
vi.hoisted(() => {
  process.env.AI_CHAT_MODEL = 'audit/primary-slow';
  process.env.OPENROUTER_MODEL = 'audit/fallback-fast';
  process.env.OPENROUTER_API_KEY = 'test-key';
});

const { recordUsage } = vi.hoisted(() => ({ recordUsage: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../postgresAiContext', () => ({
  postgresAiContext: {
    checkAndIncrementLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-03' }),
    checkAndIncrementBulkLimit: vi.fn().mockResolvedValue({ ok: true, day: '2026-12-03' }),
    refundDailyLimit: vi.fn().mockResolvedValue(undefined),
    refundBulkLimit: vi.fn().mockResolvedValue(undefined),
    refundGlobalRequest: vi.fn().mockResolvedValue(undefined),
    resetCooldown: vi.fn().mockResolvedValue(undefined),
    recordUsage,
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

const enc = new TextEncoder();
const frame = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
const models: string[] = [];
vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
  const model = (JSON.parse(String(init?.body)) as { model: string }).model;
  models.push(model);
  if (model === 'audit/primary-slow') {
    // Основная модель молчит, пока её не оборвут.
    return new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  }
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(frame({ id: 'x', model, choices: [{ index: 0, delta: { content: 'MARKER_A5_ответ запасной модели' } }] })));
      c.enqueue(enc.encode(frame({ id: 'x', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })));
      c.enqueue(enc.encode('data: [DONE]\n\n'));
      c.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}));

import { handleChat } from '../chat';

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

describe('A5 audit: учёт хода, отвеченного запасной моделью', () => {
  it('ai_usage_calls.model — модель, которая ответила, а не основная', async () => {
    const res = new FakeRes();
    const body = { personaId: 'cbt', messages: [{ role: 'user', content: 'Немного текста про день, достаточно длинного для валидации.' }] };
    await handleChat(new FakeReq(body) as unknown as IncomingMessage, res as unknown as ServerResponse);
    expect(res.body).toContain('MARKER_A5_ответ запасной модели');
    expect(models).toEqual(['audit/primary-slow', 'audit/fallback-fast']);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    const opts = recordUsage.mock.calls[0]![3] as { model?: string };
    expect(opts.model).toBe('audit/fallback-fast');
  }, 30_000);
});
