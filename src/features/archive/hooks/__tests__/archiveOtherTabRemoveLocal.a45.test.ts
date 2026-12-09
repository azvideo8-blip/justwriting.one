// Аудит 09.12 A45. Синтетика (MARKER_DAILY_A45). 3c5fa182: возврат во вкладку перечитывает ВСЕ
// строки из локальной базы; mergeRows (useArchiveSessions.ts:37-51) убирает локальную строку,
// которой нет в базе, «как полное чтение». Но после «Убрать локальную копию» в соседней
// вкладке полное чтение покажет облачную строку, а обновление строк облако не читает —
// заметка пропадает из архива вкладки B до полного перечитывания.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { subDays } from 'date-fns';
import { clearAllLocalStores, getLocalDb } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { DocumentService } from '@/core/services/DocumentService';
import { VersionService } from '@/core/services/VersionService';
import { StorageService } from '@/core/services/StorageService';
import { useArchiveSessions } from '@/features/archive/hooks/useArchiveSessions';
import type { Document } from '@/types';
import type { AppUser } from '@/core/auth/types';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const UID = 'u_a45_rmlocal';
const user = { uid: UID } as AppUser;
const setVisibility = (v: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('A45: «убрать локальную копию» в соседней вкладке', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); vi.restoreAllMocks(); });

  it('заметка остаётся в архиве вкладки B (облачной строкой)', async () => {
    const at = subDays(new Date(), 3);
    const id = await LocalDocumentService.createDocument(UID, { title: 'MARKER_DAILY_A45_RM' });
    const db = await getLocalDb(UID);
    const doc = (await db.get('documents', id))!;
    await db.put('documents', { ...doc, linkedCloudId: doc.uuid, totalWords: 3, lastSessionAt: at.getTime(), firstSessionAt: at.getTime(), currentVersion: 1, lastSyncedCloudVersion: 1 });
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{
      id: doc.uuid!, userId: UID, title: 'MARKER_DAILY_A45_RM', currentVersion: 1, totalWords: 3, totalDuration: 60,
      sessionsCount: 1, firstSessionAt: at, lastSessionAt: at,
    } as Document]);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue([]);

    const tabB = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(tabB.result.current.listState.status).toBe('data'));
    expect(tabB.result.current.sessions).toHaveLength(1);

    act(() => setVisibility('hidden'));
    const res = await StorageService.removeLocalCopy(id, UID);   // вкладка A
    expect(res.removed).toBe(true);
    act(() => setVisibility('visible'));
    await act(async () => { await new Promise(r => setTimeout(r, 300)); });

    expect(tabB.result.current.sessions.map(s => s.title), 'заметка пропала из архива').toEqual(['MARKER_DAILY_A45_RM']);
  });
});
