// Аудит 0.11.61 (Н-1): «Удалить разбор ИИ» в читалке (телефон) не убрал всё — разбор
// остаётся на экране, и повторное нажатие снова удаляет, а не запускает разбор (вызов модели).
// Мутация: setSummary(null) без проверки localFailed — красный (второе нажатие уходит в разбор).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../../../test/utils/render';
import { ToastProvider } from '../../../../shared/components/Toast';
import type { ArchiveSession } from '../../types';

const loadSessionContent = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/services/UnifiedSessionLoader', async (orig) => ({ ...(await orig<object>()), loadSessionContent }));
vi.mock('../../../../core/storage/localDb', async (orig) => ({ ...(await orig<object>()), getLocalDb: async () => ({ get: vi.fn() }) }));
vi.mock('../../../../core/auth', async (orig) => ({ ...(await orig<object>()), getCurrentUser: () => ({ uid: 'user-1' }) }));
vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'mobile', setLayoutMode: vi.fn() }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: vi.fn(async () => true) }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { DocumentPreview } from '../DocumentPreview';

const base: ArchiveSession = {
  id: 'doc-a61', userId: 'user-1', title: 'Заметка', content: 'Синтетический текст.', duration: 60, wordCount: 3, charCount: 20, wpm: 3, tags: [], createdAt: Date.now(), _isLocal: true,
};
const onClearAnalysis = vi.fn();
const onAnalyzeNote = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  loadSessionContent.mockResolvedValue({ content: base.content, _contentNotLoaded: false });
});

async function pressAi() {
  fireEvent.click(await screen.findByRole('button', { name: 'Действия с заметкой' }));
  fireEvent.click(await screen.findByRole('button', { name: /Удалить разбор ИИ/ }));
}

describe('аудит 0.11.61 (Н-1): читалка — неполное удаление разбора повторимо', () => {
  it('localFailed → тост ошибки, второе нажатие снова удаляет', async () => {
    onClearAnalysis.mockResolvedValue({ cloudSynced: true, localFailed: true });
    renderWithProviders(
      <MemoryRouter>
        <ToastProvider>
          <DocumentPreview session={base} onClose={vi.fn()} onContinue={vi.fn()}
            fetchSummary={async () => ({ documentId: base.id, summary: 'Синтетическая сводка.', themes: ['тема'], tone: 'спокойный', insights: [], extractedFacts: [] }) as never}
            fetchRelatedNotes={async () => [] as never}
            onClearAnalysis={onClearAnalysis} onAnalyzeNote={onAnalyzeNote} />
        </ToastProvider>
      </MemoryRouter>,
    );
    await pressAi();
    expect(await screen.findByText(/Разбор удалён не полностью/)).toBeTruthy();
    await pressAi();
    await waitFor(() => expect(onClearAnalysis).toHaveBeenCalledTimes(2));
    expect(onAnalyzeNote).not.toHaveBeenCalled();
  });
});
