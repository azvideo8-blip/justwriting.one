// UX-1(в): «Сохранить и разобрать» в окне завершения. Разбор — только по этой кнопке;
// у скрытой от ИИ заметки кнопки нет; обычное «Сохранить» разбор не зовёт.
// Мутации: звать onAnalyzeSaved из finishSave(false) без флага → тест «обычное» красный;
// убрать analyzeHidden из canSaveAnalyze → тест «скрытая» красный.
import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { WritingFinishModal } from '../WritingFinishModal';
import { useContentStore } from '../../store/useContentStore';
import { useTimerStore } from '../../store/useTimerStore';
import { useSessionMetaStore } from '../../store/useSessionMetaStore';

let layoutMode: 'desktop' | 'mobile' = 'mobile';

const mockShowToast = vi.fn();
vi.mock('../../../../shared/components/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
vi.mock('../../../../shared/hooks/useLayoutMode', () => ({
  useLayoutMode: () => ({ layoutMode, setLayoutMode: vi.fn() }),
}));
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../core/settings/WritingSettingsContext', () => ({
  useWritingSettings: () => ({
    quietStats: false,
    setQuietStats: vi.fn(),
    effectiveHeaderVisibility: { sessionTime: true, sessionWords: true, totalWords: true, wpm: true },
  }),
}));
vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    AnimatePresence: ({ children }: any) => <>{children}</>,
    motion: {
      div: ({ children, className, onClick, ...props }: any) => (
        <div className={className} onClick={onClick} {...props}>{children}</div>
      ),
      button: ({ children, className, onClick, ...props }: any) => (
        <button className={className} onClick={onClick} {...props}>{children}</button>
      ),
    },
    useReducedMotion: () => true,
  };
});
vi.mock('../WpmChart', () => ({ WpmChart: () => <div data-testid="wpm-chart" /> }));
vi.mock('../../../lifeLog/hooks/useCorpusDf', () => ({
  buildCorpusDf: vi.fn().mockResolvedValue({ df: new Map(), N: 0 }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));


type Props = Partial<ComponentProps<typeof WritingFinishModal>>;
function renderModal(over: Props = {}) {
  const onSave = vi.fn().mockResolvedValue({ docId: 'doc_1', cloudSynced: true, isTooLarge: false });
  const onAnalyzeSaved = vi.fn().mockResolvedValue({ ok: true, indexed: 'ok' });
  const isNoteHiddenFromAI = vi.fn().mockResolvedValue(false);
  render(<WritingFinishModal isOpen onCancel={vi.fn()} onSave={onSave} onAnalyzeSaved={onAnalyzeSaved} isNoteHiddenFromAI={isNoteHiddenFromAI} {...over} />);
  return { onSave, onAnalyzeSaved, isNoteHiddenFromAI };
}

describe.each(['mobile', 'desktop'] as const)('UX-1: «Сохранить и разобрать» (%s)', (mode) => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    layoutMode = mode;
    useContentStore.setState({ content: 'Глина сохнет быстро. Глазурь ложится ровно не с первого раза.', wordCount: 36, initialWordCount: 0, wpm: 40 });
    useTimerStore.setState({
      seconds: 40, sessionStartSeconds: 0, accumulatedDuration: 40, totalPauseSeconds: 0,
      wordGoalReached: false, timeGoalReached: false, status: 'idle',
    } as Partial<ReturnType<typeof useTimerStore.getState>>);
    useSessionMetaStore.setState({ savedDocumentId: 'doc_1', sessionStartTime: Date.now() });
  });

  it('кнопка сохраняет и зовёт разбор по сохранённой заметке', async () => {
    const { onSave, onAnalyzeSaved } = renderModal({ savedDocumentId: 'doc_1' });
    fireEvent.click(await screen.findByRole('button', { name: 'finish_save_analyze' }));
    await waitFor(() => expect(onAnalyzeSaved).toHaveBeenCalledWith('doc_1'));
    expect(onSave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('ai_note_analyzed', 'success'));
  });

  it('контролов в листе остаётся ≤ 14 (e2e-храповик finish-sheet.mc3)', async () => {
    const { container } = (() => { const r = renderModal({ savedDocumentId: 'doc_1' }); return { container: document.body, ...r }; })();
    await screen.findByRole('button', { name: 'finish_save_analyze' });
    const n = container.querySelectorAll('[aria-labelledby="finish-modal-title"] :is(button, input, [role="button"])').length;
    if (mode === 'mobile') expect(n).toBeLessThanOrEqual(14);
  });

  it('обычное «Сохранить» разбор не зовёт', async () => {
    const { onSave, onAnalyzeSaved } = renderModal({ savedDocumentId: 'doc_1' });
    await screen.findByRole('button', { name: 'finish_save_analyze' });
    fireEvent.click(screen.getByRole('button', { name: 'common_save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onAnalyzeSaved).not.toHaveBeenCalled();
  });

  it('скрытой от ИИ заметке кнопки нет; сбой чтения — тоже', async () => {
    const hidden = renderModal({ savedDocumentId: 'doc_1', isNoteHiddenFromAI: vi.fn().mockResolvedValue(true) });
    await waitFor(() => expect(hidden.isNoteHiddenFromAI).not.toBeUndefined());
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'finish_save_analyze' })).toBeNull();
    cleanup();
    renderModal({ savedDocumentId: 'doc_1', isNoteHiddenFromAI: vi.fn().mockRejectedValue(new Error('idb')) });
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'finish_save_analyze' })).toBeNull();
  });

  it('разбор отказал — тост с отказом, а не «разобрана»', async () => {
    const { onAnalyzeSaved } = renderModal({ savedDocumentId: 'doc_1', onAnalyzeSaved: vi.fn().mockResolvedValue({ ok: false, error: 'AI_CONSENT_REQUIRED' }) });
    fireEvent.click(await screen.findByRole('button', { name: 'finish_save_analyze' }));
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(mockShowToast).not.toHaveBeenCalledWith('ai_note_analyzed', 'success');
    void onAnalyzeSaved;
  });

  it('новая заметка (id ещё нет) — кнопка есть', async () => {
    renderModal({ savedDocumentId: null });
    expect(await screen.findByRole('button', { name: 'finish_save_analyze' })).toBeInTheDocument();
  });
});
