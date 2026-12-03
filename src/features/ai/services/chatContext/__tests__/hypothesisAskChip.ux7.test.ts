// UX-7: чип «Какие тут могут быть версии?» шлёт каноническую фразу, и её узнаёт тот же
// распознаватель прямой просьбы (К26-1), что ставит ход с опорами. Правка слова «версии» в
// фразе или в DIRECT_RE → красный. Чип не нужен в кризисном ходе и характеру без гипотезы.
// Мутации: заменить фразу на «Что тут происходит?» → первый тест красный;
// убрать `!crisisActive` из hypothesisChipAllowed → третий красный.
import { describe, it, expect } from 'vitest';
import { HYPOTHESIS_ASK_PHRASE, HYPOTHESIS_PERSONAS, hypothesisChipAllowed } from '../../../../../shared/ai/hypothesisRule';
import { directHypothesisAsk, hypothesisAskOf } from '../hypothesisTurn';

describe('чип версий (UX-7)', () => {
  it.each(HYPOTHESIS_PERSONAS)('фраза чипа — прямая просьба для характера %s', (persona) => {
    expect(directHypothesisAsk(HYPOTHESIS_ASK_PHRASE, persona)).toBe(true);
    expect(hypothesisAskOf(HYPOTHESIS_ASK_PHRASE, persona)).toBe('direct');
  });
  it('у Редактора фраза — обычный ход, и чипа нет', () => {
    expect(directHypothesisAsk(HYPOTHESIS_ASK_PHRASE, 'editor')).toBe(false);
    expect(hypothesisChipAllowed('editor', false, true)).toBe(false);
  });
  it('в кризисном ходе чипа нет, без кризиса — есть', () => {
    expect(hypothesisChipAllowed('coach', true, true)).toBe(false);
    expect(hypothesisChipAllowed('coach', false, true)).toBe(true);
  });
  // Владелец 03.12: в пустом разговоре чипа нет. Мутация — снять `hasAnswer` — красный.
  it('в пустом разговоре чипа нет', () => {
    expect(hypothesisChipAllowed('coach', false, false)).toBe(false);
  });
});
