// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { LanguageProvider } from '../../../../../shared/i18n';
import { ThinkingIndicator } from '../ThinkingIndicator';
import { setAIStage } from '../../../store/useAIStageStore';

// MV-2: след этапов и перекат слова занятия.
// Мутации:
//  (1) считать штрихи по номеру этапа в типе AIStage (индекс + 1), а не по увиденным →
//      перескок query → memory даёт 5 штрихов вместо 2 → первый красный;
//  (2) общий key={stage} на всю строку → счётчик секунд перемонтируется → второй красный.
const ui = <LanguageProvider><ThinkingIndicator name="Коуч" /></LanguageProvider>;
const dashes = () => [...screen.getByTestId('ai-stage-trail').children];

afterEach(() => act(() => setAIStage(null)));

describe('MV-2: след этапов', () => {
  it('штрихи — по реально увиденным этапам: пройденные и один текущий', () => {
    render(ui);
    // Пока этапа нет — один «живой» штрих, не пустота.
    expect(dashes()).toHaveLength(1);
    act(() => setAIStage('query'));
    act(() => setAIStage('search'));
    act(() => setAIStage('rank'));
    expect(dashes()).toHaveLength(3);
    expect(dashes().filter(d => d.className.includes('opacity-50'))).toHaveLength(2);
    expect(dashes().at(-1)!.className).toContain('stage-dash-now');
    // search и rank повторяются в многошаговом поиске — нового штриха нет, число не убывает.
    act(() => setAIStage('search'));
    expect(dashes()).toHaveLength(3);
    // Перескок: memory — пятый в типе, но четвёртый увиденный.
    act(() => setAIStage('memory'));
    expect(dashes()).toHaveLength(4);
    expect(screen.getByTestId('ai-stage-trail').getAttribute('aria-hidden')).toBe('true');
  });

  it('перескок этапов не добавляет лишних штрихов', () => {
    render(ui);
    act(() => setAIStage('query'));
    act(() => setAIStage('memory'));
    expect(dashes()).toHaveLength(2);
  });

  it('смена этапа не перемонтирует имя и счётчик секунд', () => {
    render(ui);
    act(() => setAIStage('query'));
    const seconds = screen.getByTestId('ai-thinking-seconds');
    const name = screen.getByText('Коуч');
    act(() => setAIStage('search'));
    expect(screen.getByTestId('ai-thinking-seconds')).toBe(seconds);
    expect(screen.getByText('Коуч')).toBe(name);
    expect(seconds.className).toContain('tabular-nums');
    expect(screen.getByText('ищет в заметках')).toBeTruthy();
  });
});
