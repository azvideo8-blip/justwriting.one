// К35-1 (случай #35): род решён, строка в промпте есть, а ответ говорит о человеке
// формой другого рода. Только счёт в [chat-end]. Синтетика.
// Мутации: считать «верный» род неверным — красный; не вырезать кавычки — красный;
// не передавать род в аудит — поля нет, красный.
import { describe, it, expect } from 'vitest';
import { countGenderMismatch } from '../authorGender';
import { auditAnswer } from '../answerAudit';

describe('К35-1: формы другого рода о человеке', () => {
  it('женский род решён — мужская форма о «ты» считается', () => {
    expect(countGenderMismatch('Ты устал за неделю, и ты был прав, что отказался.', 'f')).toBe(2);
    expect(countGenderMismatch('Ты устала за неделю, и ты была права.', 'f')).toBe(0);
  });

  it('мужской род решён — женская форма и краткая форма считаются', () => {
    expect(countGenderMismatch('Ты сказала главное. Ты готова начать?', 'm')).toBe(2);
    expect(countGenderMismatch('Ты сказал главное. Ты готов начать?', 'm')).toBe(0);
  });

  it('цитата в кавычках — чужие слова, не считаются; без рода — 0', () => {
    expect(countGenderMismatch('Сестра писала: «ты устал от меня». Ты устала, это видно.', 'f')).toBe(0);
    expect(countGenderMismatch('Ты устал.', null)).toBe(0);
  });

  it('аудит пишет поле только когда род известен', () => {
    const doc = '[#n1 · 2026-12-01] Синтетика.';
    expect(auditAnswer('Ты устал за неделю.', doc, doc, [], 'f')?.gender_mismatch).toBe(1);
    expect(auditAnswer('Ты устал за неделю.', doc, doc, [])).not.toHaveProperty('gender_mismatch');
  });
});
