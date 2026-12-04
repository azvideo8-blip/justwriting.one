// MV-6a: забор сообщает открытому архиву, какие заметки реально пришли.
// Мутации:
//  (1) класть в appliedIds все строки страницы (и пропущенную) → первый красный:
//      своя/не тронутая строка светилась бы как «пришедшая»;
//  (2) не слать событие из SyncService.pullNotes → второй красный;
//  (3) слать событие и когда ничего не применено → третий красный (лишнее перечитывание).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('../../data/providers/pullChanges', async (orig) => ({
  ...(await orig<typeof import('../../data/providers/pullChanges')>()),
  pullChangesSince: vi.fn(),
}));
vi.mock('../DocumentService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../DocumentService')>();
  return { ...actual, parseCloudDocument: vi.fn() };
});
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../sync/syncFlags', async (orig) => ({
  ...(await orig<typeof import('../../sync/syncFlags')>()),
  syncPullByRevEnabled: vi.fn(async () => true),
}));
vi.mock('../../utils/streakFreeze', () => ({ syncStreakFreezesWithCloud: vi.fn(async () => undefined) }));

import { pullChangesSince } from '../../data/providers/pullChanges';
import { parseCloudDocument } from '../DocumentService';
import { CloudSyncService, type PullNotesResult } from '../CloudSyncService';
import { LocalStorageService } from '../LocalStorageService';
import { SyncService } from '../SyncService';
import { onDomainEvent, type DomainEvent } from '../../events/domainEvents';
import type { Document } from '../../../types';
import type { LocalDocument } from '../../storage/localDb';

const UID = 'u_mv6_pull';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(pullChangesSince).mockReset();
  vi.mocked(parseCloudDocument).mockReset();
});

const result = (extra: Partial<PullNotesResult>): PullNotesResult => ({
  downloaded: 0, reconciled: 0, skipped: 0, corrupted: 0, failed: 0, documentsRev: 0, versionsRev: 0, deferred: 0, ...extra,
});

describe('MV-6a: забор называет применённые строки', () => {
  it('две скачанные и одна пропущенная (локальная копия «только здесь») → ровно две', async () => {
    vi.spyOn(CloudSyncService, 'relinkOrphanedDocuments').mockResolvedValue({ relinked: 0, skippedIds: [] });
    vi.spyOn(LocalStorageService, 'getDocumentsByOwner').mockResolvedValue([
      { id: 'loc_here', uuid: 'cloud_here', localOnly: true } as unknown as LocalDocument,
    ]);
    vi.spyOn(CloudSyncService, 'addLocalCopy').mockResolvedValue({ localId: 'loc_new', skippedVersions: 0 });
    vi.mocked(parseCloudDocument).mockImplementation(async (row: unknown) =>
      ({ id: (row as { uuid: string }).uuid, uuid: (row as { uuid: string }).uuid, title: 'Синтетика' }) as unknown as Document);
    vi.mocked(pullChangesSince).mockImplementation(async (_uid, table, since) =>
      (table === 'documents' && since === 0
        ? { rows: [
          { uuid: 'cloud_a', rev: 1, deleted_at: null },
          { uuid: 'cloud_here', rev: 2, deleted_at: null },
          { uuid: 'cloud_b', rev: 3, deleted_at: null },
        ] }
        : { rows: [] }) as never);

    const res = await CloudSyncService.pullNotesByRev(UID);

    expect(res.downloaded).toBe(2);
    expect(res.skipped).toBe(1);
    expect(res.appliedIds).toEqual(['cloud_a', 'cloud_b']);
  });

  it('SyncService.pullNotes шлёт sync.notesPulled с uuid применённых', async () => {
    vi.spyOn(CloudSyncService, 'pullNotesByRev').mockResolvedValue(result({ downloaded: 1, reconciled: 1, appliedIds: ['cloud_a', 'cloud_b'] }));
    const seen: DomainEvent[] = [];
    const off = onDomainEvent(e => { seen.push(e); });
    try {
      await SyncService.pullNotes(UID);
    } finally {
      off();
    }
    expect(seen.filter(e => e.type === 'sync.notesPulled')).toEqual([{ type: 'sync.notesPulled', userId: UID, ids: ['cloud_a', 'cloud_b'] }]);
  });

  it('ничего не применено или сейф заперт — события нет', async () => {
    const pull = vi.spyOn(CloudSyncService, 'pullNotesByRev');
    pull.mockResolvedValueOnce(result({ skipped: 3, appliedIds: [] }));
    pull.mockResolvedValueOnce(result({ locked: true }));
    const seen: DomainEvent[] = [];
    const off = onDomainEvent(e => { seen.push(e); });
    try {
      await SyncService.pullNotes(UID);
      await SyncService.pullNotes(UID);
    } finally {
      off();
    }
    expect(seen.filter(e => e.type === 'sync.notesPulled')).toEqual([]);
  });
});
