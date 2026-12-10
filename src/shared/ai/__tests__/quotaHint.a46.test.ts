// Отказ по оплате в теле 4xx поставщика. Аудит 10.12-2 (третий круг): только явные слова
// оплаты и лимита ключа/трат; длина, размер, токены, частота — никогда; эхо запроса в теле
// (слово context) настоящую оплату не прячет.
// Мутации: вернуть ветку «exceeded … limit» — красный «не оплата»; вернуть запрет
// «context|length» по всему телу — красный «эхо запроса»; убрать «spending limit» или
// «key limit» — красный «оплата».
import { describe, it, expect } from 'vitest';
import { isQuotaRefusal } from '../errorShape';

describe('isQuotaRefusal: какие 4xx — оплата', () => {
  it('длина, размер, токены, частота — не оплата', () => {
    for (const body of [
      '{"error":{"message":"This model\'s maximum context length exceeded","code":"context_length_exceeded"}}',
      'Input exceeded the context limit',
      'Input exceeded the maximum token limit for this model',
      'Request exceeded the max_tokens limit',
      'Image size exceeded the 5MB limit',
      'You exceeded the rate limit',
      // Ревью 0.11.50 (L1): «billing» в эхе запроса — не оплата.
      '{"error":{"message":"Bad request"},"input":"заметка про billing"}',
    ]) expect(isQuotaRefusal(400, body), body).toBe(false);
  });
  it('лимит ключа, траты, квота, баланс — оплата', () => {
    for (const body of [
      'Key limit exceeded (total limit).', 'spending cap exceeded', 'Insufficient quota', 'credit limit exceeded',
      'You have exceeded your monthly spending limit', 'insufficient_credits', 'Insufficient balance', 'budget limit reached',
      // Ревью 0.11.50 (L1). Мутация: убрать ветку «budget … exceeded» — красный.
      'Budget has been exceeded!', 'Credits exceeded for this key', 'Недостаточно средств на балансе',
    ]) expect(isQuotaRefusal(403, body), body).toBe(true);
  });
  it('эхо запроса со словом context не прячет оплату', () => {
    expect(isQuotaRefusal(403, '{"error":{"message":"Key limit exceeded (total limit)."},"context":"x","length":3}')).toBe(true);
  });
  it('402 — всегда оплата, 429 — частота, не оплата', () => {
    expect(isQuotaRefusal(402, '')).toBe(true);
    expect(isQuotaRefusal(429, 'quota')).toBe(false);
  });
});
