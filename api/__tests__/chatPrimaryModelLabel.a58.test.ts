// Аудит 0.11.58 (Н-E; мутация — вернуть угадывание по префиксу modelId — красный): основная
// модель — подвижный слаг, поставщик отвечает версией, имя которой начинается как у запасной.
// Ход ответила основная — учёт пишет основную, а не запасную.
// Настоящий SDK и настоящая обёртка fetch; мокаются край: БД-контекст, сессия, fetch поставщика.
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { IncomingMessage, ServerResponse } from 'http';

// vi.hoisted: модели читаются при импорте chat.ts, а импорты поднимаются выше присваиваний.
vi.hoisted(() => {
  process.env.AI_CHAT_MODEL = '~audit/model-latest';
  process.env.OPENROUTER_MODEL = 'audit/model';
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
vi.mock('../auth', () => ({ requireSession: vi.fn(async () => ({ uid: 'u_audit_a58' })) }));

const enc = new TextEncoder();
const frame = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
const models: string[] = [];
vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
  const model = (JSON.parse(String(init?.body)) as { model: string }).model;
  models.push(model);
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(frame({ id: 'x', model: 'audit/model-1214', choices: [{ index: 0, delta: { content: 'MARKER_A58_ответ основной модели' } }] })));
      c.enqueue(enc.encode(frame({ id: 'x', model: 'audit/model-1214', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })));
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

describe('A58 audit: учёт хода, отвеченного основной моделью', () => {
  it('ai_usage_calls.model — основная, хотя имя версии начинается как у запасной', async () => {
    const res = new FakeRes();
    const body = { personaId: 'cbt', messages: [{ role: 'user', content: 'Немного текста про день, достаточно длинного для валидации.' }] };
    await handleChat(new FakeReq(body) as unknown as IncomingMessage, res as unknown as ServerResponse);
    expect(res.body).toContain('MARKER_A58_ответ основной модели');
    expect(models).toEqual(['~audit/model-latest']);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    const opts = recordUsage.mock.calls[0]![3] as { model?: string };
    expect(opts.model).toBe('~audit/model-latest');
  }, 30_000);
});
