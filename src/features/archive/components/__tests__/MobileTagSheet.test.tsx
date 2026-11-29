// Владелец 28.11: лист «Добавить тег» на телефоне. Разбор ввода — как у InlineTags.
import { describe, it, expect } from 'vitest';
import { withTag } from '../MobileTagSheet';

describe('withTag', () => {
  it('«#» в начале снимается, пробелы обрезаются', () => {
    expect(withTag(['a'], '  ##Море ')).toEqual(['a', 'Море']);
  });
  it('тот же тег в другом регистре — не дублируется', () => {
    expect(withTag(['Море'], 'море')).toBeNull();
  });
  it('пусто — ничего', () => {
    expect(withTag(['a'], ' # ')).toBeNull();
  });
});
