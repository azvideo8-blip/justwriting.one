// SV-1 (владелец 07.12): «Сохранить как…» в меню «⋯» на десктопе — без захода в заметку.
// Пункт перед «Удалить заметку», открывает форматы (с PDF), формат сохраняет ту же заметку.
// Облачная без текста — текст докачивается; запертая — отказ, файла нет.
// Мутации: (1) не вставлять saveAs в entries — красный «пункт есть»; (2) onSelect
// пункта без setSaveAsAnchor — красный «форматы»; (3) в useNoteExport не докачивать —
// красный «облачная».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { getSessionKey } from '../../../../core/crypto/encrypt';
import { NoteRow } from '../NoteRow';
import type { ArchiveSession } from '../../types';

vi.mock('../../../../core/crypto/encrypt', async (importActual) => ({
  ...(await importActual<typeof import('../../../../core/crypto/encrypt')>()), getSessionKey: vi.fn(),
}));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }) }));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ profile: null, user: null }) }));
const exp = vi.hoisted(() => ({ exportAsTxt: vi.fn(), exportAsMd: vi.fn(), exportAsPdf: vi.fn(), exportAsDocx: vi.fn() }));
vi.mock('../../../../core/services/ArchiveExportService', async (orig) => ({
  ...(await orig<typeof import('../../../../core/services/ArchiveExportService')>()), ...exp,
}));
const loadSessionContent = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({ loadSessionContent }));

const note = (extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id: 'doc_1', userId: 'u1', content: 'Синтетический текст заметки.', duration: 60, wordCount: 3, charCount: 28, wpm: 3,
  title: 'Синтетика', tags: [], createdAt: new Date(2026, 11, 7, 9), sessionStartTime: new Date(2026, 11, 7, 9).getTime(),
  _isLocal: true, ...extra,
});

function openMenu(session: ArchiveSession) {
  render(<NoteRow session={session} onOpen={vi.fn()} t={k => k} language="ru" userId="user_1" onDelete={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'archive_note_actions' }));
  return screen.getByRole('menu', { name: 'archive_note_actions' });
}
function chooseFormat(name: string) {
  const formats = screen.getByRole('menu', { name: 'archive_save_as' });
  fireEvent.click(within(formats).getByRole('menuitem', { name }));
}

describe('SV-1: «Сохранить как…» в меню заметки на десктопе', () => {
  beforeEach(() => {
    cleanup(); vi.clearAllMocks();
    vi.mocked(getSessionKey).mockReturnValue({ key: 'k' } as never);
  });

  it('пункт есть и стоит перед «Удалить заметку»', () => {
    const menu = openMenu(note());
    const names = within(menu).getAllByRole('menuitem').map(b => b.getAttribute('aria-label') ?? b.textContent);
    expect(names.indexOf('archive_save_as'), 'пункта нет').toBeGreaterThan(-1);
    expect(names.indexOf('archive_save_as')).toBe(names.indexOf('archive_delete') - 1);
  });

  it('форматы с PDF; выбранный сохраняет эту заметку', async () => {
    const menu = openMenu(note());
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'archive_save_as' }));
    const formats = screen.getByRole('menu', { name: 'archive_save_as' });
    expect(within(formats).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['export_txt', 'export_md', 'export_pdf', 'export_docx']);
    chooseFormat('export_md');
    await waitFor(() => expect(exp.exportAsMd).toHaveBeenCalledTimes(1));
    expect(exp.exportAsMd.mock.calls[0]![0].content).toBe('Синтетический текст заметки.');
  });

  it('облачная без текста — текст докачивается перед сохранением', async () => {
    loadSessionContent.mockResolvedValueOnce({ content: 'Облачный синтетический текст.', _contentNotLoaded: false });
    const menu = openMenu(note({ _isLocal: false, content: '', _contentNotLoaded: true }));
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'archive_save_as' }));
    chooseFormat('export_txt');
    await waitFor(() => expect(exp.exportAsTxt).toHaveBeenCalledTimes(1));
    expect(exp.exportAsTxt.mock.calls[0]![0].content).toBe('Облачный синтетический текст.');
  });

  it('запертая — отказ с причиной, файла нет', async () => {
    const menu = openMenu(note({ _locked: true }));
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'archive_save_as' }));
    chooseFormat('export_docx');
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('archive_export_locked', 'error'));
    expect(exp.exportAsDocx).not.toHaveBeenCalled();
  });
});
