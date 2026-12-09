// 09.12: кнопка «Разобрать мой сегодняшний день» не давала окна «сегодня» — модель
// отвечала по сводке до вчера: «сегодняшнего дня в записях нет», хотя запись была.
// Мутация: убрать «разбери/разобрать» из asksAboutNotes — красный первый тест.
import { describe, expect, it } from 'vitest';
import { parseTemporalQuery } from '../temporalQueryParser';

describe('просьба разобрать день — окно дня', () => {
  it.each([
    ['Разобрать мой сегодняшний день', 'сегодня'],
    ['Разбери вчерашний день', 'вчера'],
    ['давай разберём сегодня', 'сегодня'],
  ])('%s → окно «%s»', (text, phrase) => {
    expect(parseTemporalQuery(text)).toMatchObject({ type: 'dateRange', phrase });
  });

  it('рассказ о событии с «разбирал» — без окна', () => {
    expect(parseTemporalQuery('вчера весь вечер разбирал шкаф и устал как собака').type).not.toBe('dateRange');
  });
});
