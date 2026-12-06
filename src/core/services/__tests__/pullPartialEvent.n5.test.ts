// Аудит 06.12, Н-5 (A39-2): забор применил заметку (страница documents, курсор сдвинут),
// потом упал на странице versions — SyncService.pullNotes бросает, события
// sync.notesPulled нет. Следующий забор начинает за курсором и этой заметки не
// называет — открытый архив её так и не покажет.
// Мутация: событие только на успешном выходе (снять `finally` в pullNotesByRev) — красный.
import { it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('@/core/data/providers/pullChanges', async (orig) => ({
  ...(await orig<typeof import('@/core/data/providers/pullChanges')>()),
  pullChangesSince: vi.fn(),
}));
vi.mock('@/core/services/DocumentService', async (orig) => ({
  ...(await orig<typeof import('@/core/services/DocumentService')>()), parseCloudDocument: vi.fn(),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/sync/syncFlags', async (orig) => ({
  ...(await orig<typeof import('@/core/sync/syncFlags')>()), syncPullByRevEnabled: vi.fn(async () => true),
}));
vi.mock('@/core/utils/streakFreeze', () => ({ syncStreakFreezesWithCloud: vi.fn(async () => undefined) }));

import { pullChangesSince } from '@/core/data/providers/pullChanges';
import { parseCloudDocument } from '@/core/services/DocumentService';
import { CloudSyncService } from '@/core/services/CloudSyncService';
import { LocalStorageService } from '@/core/services/LocalStorageService';
import { SyncService } from '@/core/services/SyncService';
import { onDomainEvent, type DomainEvent } from '@/core/events/domainEvents';
import type { Document } from '@/types';

const UID = 'u_a39_partial';

it('заметка применена, забор упал позже — архив всё равно узнаёт о ней', async () => {
  vi.spyOn(CloudSyncService, 'relinkOrphanedDocuments').mockResolvedValue({ relinked: 0, skippedIds: [] });
  vi.spyOn(LocalStorageService, 'getDocumentsByOwner').mockResolvedValue([]);
  const addLocalCopy = vi.spyOn(CloudSyncService, 'addLocalCopy').mockResolvedValue({ localId: 'loc_b', skippedVersions: 0 });
  vi.mocked(parseCloudDocument).mockImplementation(async (row: unknown) =>
    ({ id: (row as { uuid: string }).uuid, uuid: (row as { uuid: string }).uuid, title: 'MARKER_DAILY_A39' }) as unknown as Document);
  let versionsCalls = 0;
  vi.mocked(pullChangesSince).mockImplementation(async (_uid, table, since) => {
    if (table === 'documents') return (since === 0 ? { rows: [{ uuid: 'cloud_b', rev: 1, deleted_at: null }] } : { rows: [] }) as never;
    versionsCalls++;
    if (versionsCalls === 1) throw new Error('Failed to fetch'); // сеть оборвалась на второй странице
    return { rows: [] } as never;
  });

  const seen: DomainEvent[] = [];
  const off = onDomainEvent(e => { seen.push(e); });
  try {
    await SyncService.pullNotes(UID).catch(() => undefined); // первый забор: применил cloud_b и упал
    await SyncService.pullNotes(UID);                         // следующий: всё за курсором
  } finally { off(); }

  expect(addLocalCopy).toHaveBeenCalledTimes(1); // заметка действительно легла на устройство
  const pulled = seen.filter(e => e.type === 'sync.notesPulled').flatMap(e => (e as { ids?: string[] }).ids ?? []);
  expect(pulled).toContain('cloud_b');
});
