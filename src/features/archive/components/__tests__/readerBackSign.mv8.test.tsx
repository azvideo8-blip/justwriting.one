// MV-8: знак возврата совпадает с движением (R2). Без флага `note_morph` читалка
// въезжает снизу — «▾»; с флагом снизу не ездит — «‹», кнопка ведёт переездом
// назад (onBack), а системное «назад» — простым закрытием (onClose), без перехода.
// Мутации: (1) вернуть «▾» безусловно → «с флагом — „‹“» красный;
// (2) кнопка зовёт onClose при onBack → «кнопка — переезд назад» красный;
// (3) popstate зовёт onBack → «системное „назад“ — без переезда» красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../../../test/utils/render';
import { ToastProvider } from '../../../../shared/components/Toast';
import { DocumentPreview } from '../DocumentPreview';
import type { ArchiveSession } from '../../types';

vi.mock('../../../../shared/hooks/useLayoutMode', () => ({
  useLayoutMode: () => ({ layoutMode: 'mobile', setLayoutMode: vi.fn() }),
}));
vi.mock('../../../../core/services/StorageService', () => ({
  StorageService: { addLocalCopy: vi.fn(), addCloudCopy: vi.fn(), removeLocalCopy: vi.fn(), removeCloudCopy: vi.fn(), trashDocument: vi.fn() },
}));
vi.mock('../../../../core/services/LocalDocumentService', () => ({
  LocalDocumentService: { unlinkFromCloud: vi.fn(), clearLocalOnlyForUpload: vi.fn() },
}));

const session = {
  id: 'doc-mv8', userId: 'u-mv8', title: 'Про лодку', content: 'Синтетический текст заметки.',
  duration: 60, wordCount: 3, charCount: 28, wpm: 3, tags: [], createdAt: new Date(2026, 11, 4).getTime(), _isLocal: true,
} as unknown as ArchiveSession;

function open(arrival: 'slide' | 'fade' | 'morph', onBack?: () => void) {
  const onClose = vi.fn();
  renderWithProviders(
    <MemoryRouter>
      <ToastProvider>
        <DocumentPreview session={session} onClose={onClose} onContinue={vi.fn()} arrival={arrival} onBack={onBack}
          fetchSummary={vi.fn().mockResolvedValue(null)} fetchRelatedNotes={vi.fn().mockResolvedValue([])} />
      </ToastProvider>
    </MemoryRouter>,
  );
  return { onClose, back: screen.getByRole('button', { name: /Заметки/ }) };
}

describe('MV-8: знак и путь возврата из читалки', () => {
  afterEach(() => cleanup());

  it('без флага — «▾», как раньше', () => {
    expect(open('slide').back.textContent).toMatch(/^▾/);
  });

  it('с флагом — «‹» и при переезде, и при кроссфейде', () => {
    expect(open('morph').back.textContent).toMatch(/^‹/);
    cleanup();
    expect(open('fade').back.textContent).toMatch(/^‹/);
  });

  it('кнопка — переезд назад (onBack), не простое закрытие', () => {
    const onBack = vi.fn();
    const { onClose, back } = open('morph', onBack);
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('системное «назад» — без переезда (onClose)', () => {
    const onBack = vi.fn();
    const { onClose } = open('morph', onBack);
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: {} })); });
    expect(onClose).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
  });
});
