// Аудит 03.12 обл. 5 (подозрение 4): 429 и 402 поставщика на вызываемом пути шли как
// 4xx → internal/BAD_REQUEST → 500 «сбой сервиса», а потоковый путь тот же отказ отдаёт
// «попробуйте позже». Мутация: убрать ветки 429/402 — красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { classifyProviderFailure, providerAiError } from '../ai/pure';
import { AiError } from '../../src/shared/ai/context.js';

describe('classifyProviderFailure', () => {
  it.each([['OpenRouter 429: rate limited', 'UPSTREAM_RATE_LIMIT'], ['OpenRouter 402: insufficient credits', 'UPSTREAM_QUOTA']])('%s — недоступно, не ошибка запроса', (msg, reason) => {
    expect(classifyProviderFailure(new Error(msg))).toEqual({ code: 'unavailable', reason });
  });
  it('КОНТРОЛЬ: прочие 4xx — ошибка запроса', () => {
    expect(classifyProviderFailure(new Error('OpenRouter 400: bad'))).toEqual({ code: 'internal', reason: 'BAD_REQUEST' });
  });
});

// Аудит 03.12-3 Н-4: разборщик звал только чат — у разбора, векторов, граней и прочих
// 429/402 поставщика оставались 500. Теперь одна точка providerAiError.
// Мутации: убрать `(?:embed )?` из регэкспа → красный «векторы»; вернуть в
// summarizeDocument прежний `throw new AiError('internal', …)` → красный «обработчики».
describe('providerAiError — одна точка для всех обработчиков', () => {
  it.each([
    ['OpenRouter 429: rate limited', 'unavailable'],
    ['OpenRouter embed 429', 'unavailable'],
    ['OpenRouter embed 402 (quota)', 'unavailable'],
    ['OpenRouter embed 503', 'unavailable'],
    ['spending cap exceeded', 'resource-exhausted'],
    // ревью 0.11.37: provider.ts дописывает «quota» к любому коду — 403 с лимитом ключа тоже «исчерпано»
    ['OpenRouter 403 quota', 'resource-exhausted'],
    ['OpenRouter embed 400 quota', 'resource-exhausted'],
    ['OpenRouter 400: bad', 'internal'],
  ])('%s → %s', (msg, code) => {
    expect(providerAiError(new Error(msg), 'fallback').code).toBe(code);
  });

  it('своя AiError проходит как есть', () => {
    const own = new AiError('invalid-argument', 'x');
    expect(providerAiError(own, 'fallback')).toBe(own);
  });

  it('обработчики, зовущие модель, разбирают отказ через providerAiError', () => {
    const dir = join(process.cwd(), 'api', 'ai');
    const handlers = readdirSync(dir).filter(n => n.endsWith('.logic.ts'))
      .map(n => ({ n, src: readFileSync(join(dir, n), 'utf8') }))
      .filter(f => /\b(?:generate|embed)\(/.test(f.src));
    expect(handlers.length).toBeGreaterThan(10);
    expect(handlers.filter(f => !f.src.includes('providerAiError(')).map(f => f.n), 'без общей точки').toEqual([]);
    expect(handlers.filter(f => /spending cap\|quota/.test(f.src)).map(f => f.n), 'свой разбор отказа').toEqual([]);
  });
});
