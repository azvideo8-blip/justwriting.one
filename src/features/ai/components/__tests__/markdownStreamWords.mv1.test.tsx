import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => 'desktop' }));
import { MarkdownRenderer } from '../MarkdownRenderer';

// MV-1: ответ, который ещё пишется, проявляется словами.
// Мутации (каждая красит свой тест):
//  (а) убрать пропуск `code` в isOpaque → слова внутри кода режутся на спаны;
//  (б) убрать счётчик (shown всегда 0) → у слов прошлого куска снова «w-in»;
//  (в) применять проход всегда, без пропа streaming → спаны в готовом сообщении.
const words = (root: ParentNode, sel = '.w') => [...root.querySelectorAll(sel)].map(el => el.textContent);

describe('MV-1: слова стрима', () => {
  it('(а) слова — спаны; код и чип цитаты не тронуты', () => {
    const { container } = render(
      <MarkdownRenderer streaming content={'Первое **второе** `код в строке` [📅 3 мая](#cite-n1)\n\n```\nблок кода\n```'} />,
    );
    expect(words(container)).toEqual(['Первое', 'второе']);
    expect(container.querySelector('code')!.querySelector('.w')).toBeNull();
    expect(container.querySelector('pre')!.querySelector('.w')).toBeNull();
    expect(container.querySelector('button')!.querySelector('.w')).toBeNull();
    expect(container.querySelector('button')!.textContent).toBe('📅 3 мая');
  });

  it('(б) следующий кусок: «w-in» только у новых слов, каскад 45 мс и не длиннее 300 мс', () => {
    const { container, rerender } = render(<MarkdownRenderer streaming content="Раз два" />);
    expect(words(container, '.w-in')).toEqual(['Раз', 'два']);

    // Закрывшаяся разметка перемонтирует поддерево — старые слова всё равно не «w-in».
    rerender(<MarkdownRenderer streaming content={'Раз **два** три четыре пять шесть семь восемь девять десять одиннадцать'} />);
    expect(words(container)).toHaveLength(11);
    expect(words(container, '.w-in')).toEqual(['три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать']);
    const delays = [...container.querySelectorAll<HTMLElement>('.w-in')].map(el => el.style.transitionDelay);
    expect(delays.slice(0, 3)).toEqual(['0ms', '45ms', '90ms']);
    expect(delays.at(-1)).toBe('300ms');
  });

  it('(в) готовое сообщение — без спанов', () => {
    const { container } = render(<MarkdownRenderer content="Раз два три" />);
    expect(container.querySelector('.w')).toBeNull();
    expect(container.querySelector('.md-stream')).toBeNull();
    expect(container.textContent).toBe('Раз два три');
  });
});
