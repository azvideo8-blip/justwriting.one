// Дейлик 09.12-2 (подозрение 3): «context length exceeded» — не отказ по оплате.
// Мутация: вернуть голое «exceeded» в QUOTA_HINT_RE — красный первый; снять ветку
// «exceeded … limit» (дейлик 10.12 Н-3) — красный второй.
import { describe, it, expect } from 'vitest';
import { isQuotaRefusal } from '../errorShape';

describe('isQuotaRefusal: какие 4xx — оплата', () => {
  it('слишком длинный запрос — не оплата', () => {
    expect(isQuotaRefusal(400, '{"error":{"message":"This model\'s maximum context length exceeded","code":"context_length_exceeded"}}')).toBe(false);
  });
  it('лимит ключа, траты, квота — оплата', () => {
    for (const body of ['Key limit exceeded (total limit).', 'spending cap exceeded', 'Insufficient quota', 'credit limit exceeded', 'You have exceeded your monthly spending limit'])
      expect(isQuotaRefusal(403, body)).toBe(true);
  });
});
