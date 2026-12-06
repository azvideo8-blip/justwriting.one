// Аудит 06.12, П-7: тихое перечитывание по `sync.notesPulled` кладёт свежий снимок,
// где у безымянной облачной заметки снова `content: ''` + `_contentNotLoaded`, и
// держит так до конца новой догрузки: строка показывает «Заметка из облака»
// вместо выведенного из текста заголовка, превью пропадает.
// Мутация: `keepLoadedText` возвращает `fresh` как есть — красный.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '@/features/archive/hooks/useArchiveSessions';
import { emitDomainEvent } from '@/core/events/domainEvents';
import { deriveNoteTitle } from '@/features/archive/components/noteTitle';
import type { ArchiveSession } from '@/features/archive/types';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((sel: (s: { isVaultUnlocked: boolean }) => unknown) => sel({ isVaultUnlocked: false })),
}));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));
const loadAllSessions = vi.hoisted(() => vi.fn());
const loadSessionContent = vi.hoisted(() => vi.fn());
vi.mock('@/core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent }));
vi.mock('@/features/archive/services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('@/features/archive/services/archiveCrud')>()),
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const UID = 'u_p7';
const note = (id: string, extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id, userId: UID, content: 'local text', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-06T10:00:00Z'), _isLocal: true, ...extra,
});
// Как UnifiedSessionLoader.ts:196-218 отдаёт облачную заметку: текст не читан.
const cloudOnly = () => note('c', { title: '', content: '', _isLocal: false, _hasCloudCopy: true, _contentNotLoaded: true });
const TEXT = 'Синтетический первый абзац\nвторой';
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

describe('П-7: тихое чтение не возвращает догруженной заметке «только в облаке»', () => {
  it('до конца новой догрузки строка держит выведенный заголовок', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [cloudOnly(), note('a')], cloudLoadFailed: false });
    loadSessionContent.mockResolvedValueOnce({ content: TEXT, _contentNotLoaded: false });
    const user = { uid: UID } as never;
    const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(result.current.sessions.find(s => s.id === 'c')?.content).toBe(TEXT));
    const c0 = result.current.sessions.find(s => s.id === 'c')!;
    expect(deriveNoteTitle(c0.title, c0.content)).toBe('Синтетический первый абзац');

    // Забор с другого устройства принёс 'b'; тихое чтение отдаёт свежий снимок.
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('b'), cloudOnly(), note('a')], cloudLoadFailed: false });
    const second = deferred<Partial<ArchiveSession>>();
    loadSessionContent.mockReturnValueOnce(second.promise); // повторная догрузка идёт по сети
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await waitFor(() => expect(result.current.sessions.map(s => s.id)).toContain('b'));

    const c1 = result.current.sessions.find(s => s.id === 'c')!;
    // NoteRow.tsx:358-359: пустой выведенный заголовок у облачной → «Заметка из облака».
    expect({ notLoaded: c1._contentNotLoaded, title: deriveNoteTitle(c1.title, c1.content) })
      .toEqual({ notLoaded: false, title: 'Синтетический первый абзац' });
    await act(async () => { second.resolve({ content: TEXT, _contentNotLoaded: false }); await second.promise; });
  });
});
