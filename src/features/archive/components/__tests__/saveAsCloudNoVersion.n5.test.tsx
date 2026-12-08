// Дейлик 08.12: «Сохранить как…» облачной заметки, у которой строка документа уже есть, а
// версии ещё не доехали (выгрузка с другого устройства идёт; порядок «документ, потом
// версии» описан в UnifiedSessionLoader). loadSessionContent на `!latest` отдаёт
// content '' без флага — экспорт пишет пустой файл как успех (заметка в облаке 50 слов).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { NoteRow } from '@/features/archive/components/NoteRow';
import type { ArchiveSession } from '@/features/archive/types';

vi.mock('@/shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }) }));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/app/useAuthStatus', () => ({ useAuthStatus: () => ({ profile: null, user: null }) }));
const exp = vi.hoisted(() => ({ exportAsTxt: vi.fn(), exportAsMd: vi.fn(), exportAsPdf: vi.fn(), exportAsDocx: vi.fn() }));
vi.mock('@/core/services/ArchiveExportService', async (orig) => ({
  ...(await orig<typeof import('@/core/services/ArchiveExportService')>()), ...exp,
}));
// Край — облако: строки версий нет.
vi.mock('@/core/data/providers/versions', async (orig) => ({
  ...(await orig<typeof import('@/core/data/providers/versions')>()), getLatestVersion: vi.fn(async () => null),
}));

const cloudNote: ArchiveSession = {
  id: 'cloud_uuid_0812', userId: 'u1', content: '', duration: 600, wordCount: 50, charCount: 0, wpm: 0,
  title: 'MARKER_DAILY_0812', tags: [], createdAt: new Date(2026, 11, 8, 9), sessionStartTime: new Date(2026, 11, 8, 9).getTime(),
  _isLocal: false, _contentNotLoaded: true, _totalWords: 50,
} as ArchiveSession;

describe('SV-1: облачная без версий', () => {
  beforeEach(() => { cleanup(); vi.clearAllMocks(); });

  it('пустой файл не сохраняется как успех', async () => {
    render(<NoteRow session={cloudNote} onOpen={vi.fn()} t={k => k} language="ru" userId="u1" onDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'archive_note_actions' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'archive_note_actions' })).getByRole('menuitem', { name: 'archive_save_as' }));
    fireEvent.click(within(screen.getByRole('menu', { name: 'archive_save_as' })).getByRole('menuitem', { name: 'export_txt' }));
    await waitFor(() => expect(exp.exportAsTxt.mock.calls.length + showToast.mock.calls.length).toBeGreaterThan(0));
    expect(exp.exportAsTxt.mock.calls.map(c => (c[0] as ArchiveSession).content), 'пустой текст ушёл в файл').toEqual([]);
  });
});
