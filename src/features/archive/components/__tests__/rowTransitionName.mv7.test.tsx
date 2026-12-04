import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { NoteRow } from '../NoteRow';
import { ArchiveTrashView } from '../ArchiveTrashView';
import type { ArchiveSession } from '../../types';

// MV-7: переход списка находит строки по `.vt-row` и берёт имя из их `--vtn`.
// Мутация: убрать `vtRowStyle(session.id)` у строки (или класс `vt-row`) → красный:
// без имени строка в переходе не участвует — соседи снова перескакивают молча.
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ profile: null, user: null }) }));

const t = (k: string) => k;
const note: ArchiveSession = {
  id: 'doc_7', userId: 'u1', content: 'Текст заметки.', duration: 300, wordCount: 2, sessionWordsAdded: 2,
  sittings: [], charCount: 14, wpm: 6, title: 'Гончарный круг', tags: [],
  createdAt: new Date(2025, 8, 1, 9, 5), sessionStartTime: new Date(2025, 8, 1, 9, 5).getTime(), _isLocal: true,
};
const named = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.vt-row')].map(el => el.style.getPropertyValue('--vtn'));

describe('MV-7: у строк есть имя для перехода', () => {
  it('строка архива — с меткой и без', () => {
    const plain = render(<NoteRow session={note} onOpen={vi.fn()} t={t} language="ru" userId="u1" />);
    expect(named(plain.container)).toEqual(['n-doc_7']);
    plain.unmount();
    const labelled = render(<NoteRow session={{ ...note, labelId: 'l1' }} labels={[{ id: 'l1', name: 'Работа', color: '#888888' }]} onOpen={vi.fn()} t={t} language="ru" userId="u1" />);
    expect(named(labelled.container)).toEqual(['n-doc_7']);
  });

  it('строки корзины — на десктопе и на телефоне, без своего появления', () => {
    const props = { trashedSessions: [{ ...note, trashedAt: Date.now() }], onRestore: vi.fn(), onDeletePermanently: vi.fn(), onEmptyTrash: vi.fn(), t, tp: t };
    const desktop = render(<ArchiveTrashView {...props} />);
    expect(named(desktop.container)).toEqual(['n-doc_7']);
    // Раньше строка сама въезжала (`opacity: 0; translateY(6px)`) — вместе с переходом вышло бы дважды.
    expect(desktop.container.querySelector<HTMLElement>('.vt-row')!.style.opacity).toBe('');
    desktop.unmount();
    const phone = render(<ArchiveTrashView {...props} isMobile />);
    expect(named(phone.container)).toEqual(['n-doc_7']);
  });
});
