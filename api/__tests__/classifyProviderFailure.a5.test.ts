// Аудит 03.12 обл. 5 (подозрение 4): 429 и 402 поставщика на вызываемом пути шли как
// 4xx → internal/BAD_REQUEST → 500 «сбой сервиса», а потоковый путь тот же отказ отдаёт
// «попробуйте позже». Мутация: убрать ветки 429/402 — красный.
import { describe, it, expect } from 'vitest';
import { classifyProviderFailure } from '../ai/pure';

describe('classifyProviderFailure', () => {
  it.each([['OpenRouter 429: rate limited', 'UPSTREAM_RATE_LIMIT'], ['OpenRouter 402: insufficient credits', 'UPSTREAM_QUOTA']])('%s — недоступно, не ошибка запроса', (msg, reason) => {
    expect(classifyProviderFailure(new Error(msg))).toEqual({ code: 'unavailable', reason });
  });
  it('КОНТРОЛЬ: прочие 4xx — ошибка запроса', () => {
    expect(classifyProviderFailure(new Error('OpenRouter 400: bad'))).toEqual({ code: 'internal', reason: 'BAD_REQUEST' });
  });
});
