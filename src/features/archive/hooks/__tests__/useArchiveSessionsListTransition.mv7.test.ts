import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '../useArchiveSessions';
import { ArchiveSession } from '../../types';
import type { AppUser } from '../../../../core/auth/types';

// MV-7: свои действия над заметкой (в корзину, восстановить, удалить навсегда) меняют
// список под переходом — одним коммитом вместе с закрытием превью. Отказ (удаление не
// применилось) список не меняет и переход не запускает.
// Мутация: в handleTrashSession вернуть голые setSessions/setPreviewSession без
// withListTransition → первый красный (то же для восстановления и удаления).
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const note: ArchiveSession = {
  id: 's_mv7_1', userId: 'u_mv7', content: 'Текст про глину', duration: 60, wordCount: 3, charCount: 15, wpm: 3,
  title: 'Гончарный круг', tags: [], createdAt: new Date(2026, 4, 3), _isLegacy: false, _isLocal: true,
};
const other: ArchiveSession = { ...note, id: 's_mv7_2', title: 'Обжиг в субботу' };

vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({
  loadAllSessions: vi.fn(async () => ({ sessions: [note, other], cloudLoadFailed: false })),
  loadSessionContent: vi.fn(),
}));
vi.mock('../../../../core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((selector) => selector({ isVaultUnlocked: false })),
}));
vi.mock('../../services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('../../services/archiveCrud')>()),
  deleteArchiveSession: vi.fn(),
  trashArchiveSession: vi.fn(),
  restoreArchiveSession: vi.fn(),
  pruneExpiredTrash: vi.fn(async (sessions) => ({ prunedCount: 0, remainingSessions: sessions })),
}));
vi.mock('../useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const commits = vi.hoisted(() => ({ run: vi.fn((commit: () => void) => commit()) }));
vi.mock('../../utils/listTransition', async (orig) => ({
  ...(await orig<typeof import('../../utils/listTransition')>()),
  withListTransition: commits.run,
}));

import { deleteArchiveSession, restoreArchiveSession, trashArchiveSession } from '../../services/archiveCrud';

async function mount() {
  const user = { uid: 'u_mv7' } as unknown as AppUser;
  const hook = renderHook(() => useArchiveSessions(user, 'u_mv7', (k: string) => k));
  await waitFor(() => expect(hook.result.current.sessions).toHaveLength(2));
  return hook;
}

describe('MV-7: список меняется под переходом', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('в корзину: один переход, превью закрыто тем же коммитом', async () => {
    vi.mocked(trashArchiveSession).mockResolvedValueOnce({ cloudSynced: true } as Awaited<ReturnType<typeof trashArchiveSession>>);
    const { result } = await mount();
    await act(async () => { await result.current.openPreview(note); });
    expect(result.current.previewSession?.id).toBe(note.id);

    await act(async () => { await result.current.handleTrashSession(note); });
    expect(commits.run).toHaveBeenCalledTimes(1);
    expect(result.current.sessions.find(s => s.id === note.id)?.trashedAt).toBeTypeOf('number');
    expect(result.current.previewSession).toBeNull();
  });

  it('восстановить: один переход', async () => {
    vi.mocked(restoreArchiveSession).mockResolvedValueOnce({ cloudSynced: true } as Awaited<ReturnType<typeof restoreArchiveSession>>);
    const { result } = await mount();
    await act(async () => { await result.current.handleRestoreSession({ ...note, trashedAt: 1 }); });
    expect(commits.run).toHaveBeenCalledTimes(1);
  });

  it('удалить навсегда: применилось — один переход, строки нет; не применилось — перехода нет, строка на месте', async () => {
    vi.mocked(deleteArchiveSession).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: true });
    const { result } = await mount();
    await act(async () => { await result.current.handlePermanentDeleteSession(note); });
    expect(commits.run).toHaveBeenCalledTimes(1);
    expect(result.current.sessions.map(s => s.id)).toEqual([other.id]);

    vi.mocked(deleteArchiveSession).mockResolvedValueOnce({ cloudSynced: false, derivativesOk: false, applied: false });
    await act(async () => { await result.current.handlePermanentDeleteSession(other); });
    expect(commits.run).toHaveBeenCalledTimes(1);
    expect(result.current.sessions.map(s => s.id)).toEqual([other.id]);
  });
});
