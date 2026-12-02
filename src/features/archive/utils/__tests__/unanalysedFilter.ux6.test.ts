// UX-6: фильтр «не разобрано» — без разобранных и скрытых от ИИ; без карты список не трогается.
// Мутации: убрать !s.excludedFromAI → второй красный; вернуть пустой список вместо sessions при
// analysed=null → третий красный.
import { describe, it, expect } from 'vitest';
import { onlyUnanalysed } from '../unanalysedFilter';

const notes = [
  { id: 'a' }, { id: 'b' }, { id: 'c', excludedFromAI: true }, { id: 'd' },
];

describe('onlyUnanalysed (UX-6)', () => {
  it('оставляет неразобранные', () => {
    expect(onlyUnanalysed(notes, { a: true }).map(n => n.id)).toEqual(['b', 'd']);
  });
  it('скрытая от ИИ не «неразобранная», даже если разбора нет', () => {
    expect(onlyUnanalysed(notes, {}).map(n => n.id)).toEqual(['a', 'b', 'd']);
  });
  it('нет карты (сбой чтения) — список как есть, а не «ничего»', () => {
    expect(onlyUnanalysed(notes, null)).toBe(notes);
  });
});
