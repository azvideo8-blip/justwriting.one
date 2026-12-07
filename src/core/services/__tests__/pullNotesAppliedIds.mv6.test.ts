// MV-6a: забор сообщает открытому архиву, какие заметки реально пришли.
// Мутации:
//  (1) класть в appliedIds все строки страницы (и пропущенную) → первый красный:
//      своя/не тронутая строка светилась бы как «пришедшая»;
//  (2) не слать событие из pullNotesByRev → второй красный;
//  (3) слать событие и когда ничего не применено → третий красный (лишнее перечитывание).
// Н-5: событие шлёт сам pullNotesByRev (и при сбое после применения) — тесты идут
// через настоящий забор, а не подменённый.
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
import { CloudSyncService } from '../CloudSyncService';
import { LocalStorageService } from '../LocalStorageService';
import { SyncService } from '../SyncService';
import { useEncryptionStore } from '../../crypto/useEncryptionStore';
import { onDomainEvent, type DomainEvent } from '../../events/domainEvents';
import type { Document } from '../../../types';
import type { LocalDocument } from '../../storage/localDb';

const UID = 'u_mv6_pull';

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(pullChangesSince).mockReset();
  vi.mocked(parseCloudDocument).mockReset();
});

// Курсор забора живёт в fake-indexeddb по аккаунту — у каждого теста свой id.
function pageWithOneLocalOnly() {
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
}

describe('MV-6a: забор называет применённые строки', () => {
  it('две скачанные и одна пропущенная (локальная копия «только здесь») → ровно две', async () => {
    pageWithOneLocalOnly();
    const res = await CloudSyncService.pullNotesByRev(UID);

    expect(res.downloaded).toBe(2);
    expect(res.skipped).toBe(1);
    expect(res.appliedIds).toEqual(['cloud_a', 'cloud_b']);
  });

  it('SyncService.pullNotes шлёт sync.notesPulled с uuid применённых', async () => {
    pageWithOneLocalOnly();
    const seen: DomainEvent[] = [];
    const off = onDomainEvent(e => { seen.push(e); });
    try {
      await SyncService.pullNotes(`${UID}_ev`);
    } finally {
      off();
    }
    expect(seen.filter(e => e.type === 'sync.notesPulled')).toEqual([{ type: 'sync.notesPulled', userId: `${UID}_ev`, ids: ['cloud_a', 'cloud_b'] }]);
  });

  it('ничего не применено — события нет', async () => {
    // Всё пропущено (одна строка — «только здесь»).
    vi.spyOn(CloudSyncService, 'relinkOrphanedDocuments').mockResolvedValue({ relinked: 0, skippedIds: [] });
    vi.spyOn(LocalStorageService, 'getDocumentsByOwner').mockResolvedValue([
      { id: 'loc_here', uuid: 'cloud_here', localOnly: true } as unknown as LocalDocument,
    ]);
    vi.mocked(pullChangesSince).mockImplementation(async (_uid, table, since) =>
      (table === 'documents' && since === 0 ? { rows: [{ uuid: 'cloud_here', rev: 1, deleted_at: null }] } : { rows: [] }) as never);
    vi.mocked(parseCloudDocument).mockImplementation(async (row: unknown) =>
      ({ id: (row as { uuid: string }).uuid, uuid: (row as { uuid: string }).uuid, title: 'Синтетика' }) as unknown as Document);
    const seen: DomainEvent[] = [];
    const off = onDomainEvent(e => { seen.push(e); });
    try {
      expect((await SyncService.pullNotes(`${UID}_none`)).skipped).toBe(1);
    } finally {
      off();
    }
    expect(seen.filter(e => e.type === 'sync.notesPulled')).toEqual([]);
  });

  // Дейлик 07.12, подозрение 6: прежде здесь подменялся сам pullNotesByRev, а событие
  // шлёт он же — «события нет» не могло покраснеть. Теперь сейф заперт по-настоящему
  // (включён, ключа нет), а страница несёт строку, которую забор применил бы.
  // Мутация: снять проверку сейфа в pullNotesByRev — красный (событие и скачивание).
  it('сейф заперт — забор стоит, события нет', async () => {
    const uid = `${UID}_locked`;
    pageWithOneLocalOnly();
    useEncryptionStore.getState().setEncryptionEnabled(uid, true);
    const seen: DomainEvent[] = [];
    const off = onDomainEvent(e => { seen.push(e); });
    try {
      const res = await SyncService.pullNotes(uid);
      expect(res.locked).toBe(true);
      expect(res.downloaded).toBe(0);
    } finally {
      off();
      useEncryptionStore.getState().setEncryptionEnabled(uid, false);
    }
    expect(seen.filter(e => e.type === 'sync.notesPulled')).toEqual([]);
  });
});
