// Дейлик 10.12 (выжившие мутации A2/A3): countAddressMismatch не считает местоимения в
// “…” (чужие слова) и считает «ваш». Мутации: убрать `.replace(/“[^”]*”/g…)` — красный
// первый; убрать `|ваш[а-яё]*` из VY_PRON_RE — красный второй. Синтетика.
import { describe, it, expect } from 'vitest';
import { countAddressMismatch } from '../addressForm';

describe('address_mismatch: что считается', () => {
  it('“…” — чужие слова, не считаются', () => {
    expect(countAddressMismatch('Начальник сказал: “вы опоздали”. Что ты почувствовала?', 'ty')).toBe(0);
  });
  it('«ваш» при обращении на ты — сбой', () => {
    expect(countAddressMismatch('Ваш страх понятен, ты справишься.', 'ty')).toBe(1);
  });
});
