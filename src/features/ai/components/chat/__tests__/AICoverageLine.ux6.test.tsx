// UX-6: строка «Собеседник видит N из M заметок» — тихая, со ссылкой на неразобранные;
// нет данных или заметок нет — строки нет. Мутации: показывать при coverage=null → второй
// красный; ссылка при analysed===total → третий красный.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { LanguageProvider } from '../../../../../shared/i18n';

const cov = vi.hoisted(() => ({ value: null as { analysed: number; total: number } | null }));
vi.mock('../../../utils/analysisCoverage', () => ({ loadAnalysisCoverage: async () => cov.value }));

import { AICoverageLine } from '../AICoverageLine';

const ui = (onOpen?: () => void) => render(<LanguageProvider><AICoverageLine refreshKey={1} onOpenUnanalysed={onOpen} /></LanguageProvider>);

describe('AICoverageLine (UX-6)', () => {
  it('N из M и ссылка на неразобранные; склонение «заметки/заметок»', async () => {
    cov.value = { analysed: 3, total: 21 };
    const open = vi.fn();
    ui(open);
    await waitFor(() => expect(screen.getByTestId('ai-coverage-line')).toHaveTextContent('Собеседник видит 3 из 21 заметки'));
    fireEvent.click(screen.getByTestId('ai-coverage-unanalysed'));
    expect(open).toHaveBeenCalledTimes(1);
  });
  it('нет данных (сбой чтения) или заметок нет — строки нет', async () => {
    cov.value = null;
    const first = ui(vi.fn());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByTestId('ai-coverage-line')).toBeNull();
    first.unmount();
    cov.value = { analysed: 0, total: 0 };
    ui(vi.fn());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByTestId('ai-coverage-line')).toBeNull();
  });
  it('всё разобрано — строка без ссылки', async () => {
    cov.value = { analysed: 5, total: 5 };
    ui(vi.fn());
    await waitFor(() => expect(screen.getByTestId('ai-coverage-line')).toHaveTextContent('Собеседник видит 5 из 5 заметок'));
    expect(screen.queryByTestId('ai-coverage-unanalysed')).toBeNull();
  });
});
