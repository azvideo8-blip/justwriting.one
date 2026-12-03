import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  trashArchiveSession,
  restoreArchiveSession,
  deleteArchiveSession,
  emptyTrash,
  pruneExpiredTrash,
} from '../archiveCrud';
import { ArchiveSession } from '../../types';
import { useActivityLogStore } from '../../../../shared/activity/useActivityLogStore';
import { onDomainEvent } from '../../../../core/events/domainEvents';

// EC-3: часы устройства сверены с сервером (0 с); отдельные кейсы ниже меняют ответ.
const skew = vi.hoisted(() => ({ sec: 0 as number | null }));
vi.mock('../../../../core/auth/serverClockSkew', () => ({ serverClockSkewSec: async () => skew.sec }));

vi.mock('../../../../core/services/DocumentService', () => ({
  DocumentService: {
    trashDocument: vi.fn().mockResolvedValue({ cloudSynced: true }),
    restoreDocument: vi.fn().mockResolvedValue({ cloudSynced: true }),
    deleteDocument: vi.fn().mockResolvedValue({ cloudSynced: true }),
  },
}));

vi.mock('../../../../core/services/LocalDocumentService', () => ({
  LocalDocumentService: {
    trashDocument: vi.fn().mockResolvedValue(undefined),
    restoreDocument: vi.fn().mockResolvedValue(undefined),
    deleteDocument: vi.fn().mockResolvedValue(undefined),
    // DA-6: чистка корзины перечитывает строку — по умолчанию она всё ещё в корзине и давно.
    getDocument: vi.fn().mockResolvedValue({ id: 'x', trashedAt: 1 }),
  },
}));

vi.mock('../../../../core/services/StorageService', () => ({
  StorageService: {
    trashDocument: vi.fn().mockResolvedValue({ cloudSynced: true }),
    restoreDocument: vi.fn().mockResolvedValue({ cloudSynced: true }),
    deleteDocument: vi.fn().mockResolvedValue({ cloudSynced: true, derivativesOk: true, applied: true }),
  },
}));

import { StorageService } from '../../../../core/services/StorageService';

function makeSession(overrides: Partial<ArchiveSession> = {}): ArchiveSession {
  return {
    id: 's_test_1',
    userId: 'u_test_1',
    content: '',
    duration: 60,
    wordCount: 100,
    charCount: 0,
    wpm: 0,
    title: 'Synthetic test title',
    tags: [],
    createdAt: new Date(),
    _isLegacy: false,
    _isLocal: true,
    _hasCloudCopy: false,
    ...overrides,
  };
}

describe('FEAT-5 Archive Trash Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('trashArchiveSession moves note to trash without physically deleting it', async () => {
    const session = makeSession({ id: 's1', _isLocal: true, _hasCloudCopy: true, _linkedCloudId: 'c1' });
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');

    const domainEvents: unknown[] = [];
    const unsub = onDomainEvent(e => { domainEvents.push(e); });

    const result = await trashArchiveSession(session, 'u1');

    expect(result).toEqual({ cloudSynced: true });
    // StorageService.trashDocument called with (userId, localId, cloudId)
    expect(StorageService.trashDocument).toHaveBeenCalledWith('u1', 's1', 'c1');
    // StorageService.deleteDocument MUST NOT be called (not a physical deletion)
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();

    // Domain event emitted
    expect(domainEvents).toContainEqual({ type: 'note.trashed', documentId: 's1' });

    // Activity log recorded
    expect(addActivitySpy).toHaveBeenCalledWith('activity_note_trashed', undefined, 'info', 'archive');

    unsub();
  });

  it('restoreArchiveSession restores note from trash', async () => {
    const session = makeSession({ id: 's1', trashedAt: Date.now() - 10000 });
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    const domainEvents: unknown[] = [];
    const unsub = onDomainEvent(e => { domainEvents.push(e); });

    const result = await restoreArchiveSession(session, 'u1');

    expect(result).toEqual({ cloudSynced: true });
    expect(StorageService.restoreDocument).toHaveBeenCalledWith('u1', 's1', undefined);
    expect(domainEvents).toContainEqual({ type: 'note.restored', documentId: 's1' });
    expect(addActivitySpy).toHaveBeenCalledWith('activity_note_restored', undefined, 'info', 'archive');

    unsub();
  });

  // Ревью 0.11.32 (мелочь 2): удаление снято — на другом устройстве восстановили; экран
  // не пишет «удалено». Мутация: снять ветку restoredElsewhere в deleteArchiveSession — красный.
  it('удаление снято восстановлением на другом устройстве — reason restored, не «удалено»', async () => {
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: true, restoredElsewhere: true });
    const session = makeSession({ id: 's_rs', _isLocal: false, _hasCloudCopy: true, _linkedCloudId: 'c_rs' });
    const result = await deleteArchiveSession(session, 'u1');
    expect(result).toMatchObject({ applied: false, reason: 'restored' });
  });

  // Дейлик 02.12 Н-1: предпроверка теперь отвечает applied:false — ветка «восстановили»
  // и «облако не ответило» обязана сработать раньше общего !applied. Мутация: вернуть
  // проверку !applied выше — красный.
  it.each([
    [{ cloudSynced: true, derivativesOk: true, applied: false, restoredElsewhere: true as const }, 'restored'],
    [{ cloudSynced: false, derivativesOk: true, applied: false, cloudUnreadable: true as const }, 'cloud_unreadable'],
  ])('предпроверка облака: %o → reason %s', async (res, reason) => {
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce(res);
    const result = await deleteArchiveSession(makeSession({ id: 's_pre', _isLocal: false, _hasCloudCopy: true, _linkedCloudId: 'c_pre' }), 'u1');
    expect(result).toMatchObject({ applied: false, reason });
  });

  it('deleteArchiveSession permanently deletes note via StorageService.deleteDocument', async () => {
    const session = makeSession({ id: 's1', _isLocal: true, _hasCloudCopy: true, _linkedCloudId: 'c1' });
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    const domainEvents: unknown[] = [];
    const unsub = onDomainEvent(e => { domainEvents.push(e); });

    const result = await deleteArchiveSession(session, 'u1');

    expect(result).toEqual({ cloudSynced: true, derivativesOk: true, applied: true });
    expect(StorageService.deleteDocument).toHaveBeenCalledWith('u1', 's1', 'c1', { fromTrash: false });
    // DY6-5: note.deleted эмитит ядро StorageService.deleteDocument (здесь оно замотано)
    // — фича больше не добавляет своё событие: иначе двойная очистка.
    expect(domainEvents).toEqual([]);
    expect(addActivitySpy).toHaveBeenCalledWith('activity_note_deleted', undefined, 'info', 'archive');

    unsub();
  });

  // Дейлик 02.12 Н-1: облако ответило «восстановили» — заметка не ошибка, а восстановленная.
  // Мутация: снять ветку reason === 'restored' в emptyTrash → красный.
  it('emptyTrash: восстановленная на другом устройстве — в restoredIds, не в ошибках', async () => {
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: false, restoredElsewhere: true });
    const res = await emptyTrash([makeSession({ id: 's_re' })], 'u1');
    expect(res).toMatchObject({ successCount: 0, failCount: 0, restoredIds: ['s_re'] });
  });

  it('emptyTrash permanently deletes each trashed note and logs count in activity log', async () => {
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    const s1 = makeSession({ id: 's1' });
    const s2 = makeSession({ id: 's2' });

    const res = await emptyTrash([s1, s2], 'u1');

    expect(res).toEqual({ successCount: 2, failCount: 0, cloudPending: 0, deletedIds: ['s1', 's2'], restoredIds: [] });
    expect(StorageService.deleteDocument).toHaveBeenCalledTimes(2);
    expect(addActivitySpy).toHaveBeenCalledWith('activity_trash_cleared', { count: 2 }, 'info', 'archive');
  });

  it('pruneExpiredTrash lazily purges notes older than 10 days and keeps newer ones', async () => {
    const now = 1700000000000;
    const elevenDaysAgo = now - (11 * 24 * 60 * 60 * 1000);
    const fiveDaysAgo = now - (5 * 24 * 60 * 60 * 1000);

    const activeSession = makeSession({ id: 'active_1' });
    const recentTrash = makeSession({ id: 'trash_recent', trashedAt: fiveDaysAgo });
    const expiredTrash = makeSession({ id: 'trash_expired', trashedAt: elevenDaysAgo });

    const { prunedCount, remainingSessions } = await pruneExpiredTrash(
      [activeSession, recentTrash, expiredTrash],
      'u1',
      now
    );

    expect(prunedCount).toBe(1);
    expect(remainingSessions.map(s => s.id)).toEqual(['active_1', 'trash_recent']);
    expect(StorageService.deleteDocument).toHaveBeenCalledWith('u1', 'trash_expired', undefined, { fromTrash: true });
    expect(StorageService.deleteDocument).toHaveBeenCalledTimes(1);
  });

  // EC-3 (SYS-1 R4): срок считают часы устройства. Ушли или не сверены — удаления
  // навсегда нет, заметка остаётся в корзине. Мутация: снять страж часов — красный.
  it.each([['часы ушли на сутки', 86_400], ['сервер не ответил', null]])('pruneExpiredTrash: %s — ничего не удаляет', async (_n, sec) => {
    skew.sec = sec;
    const now = 1700000000000;
    const expired = makeSession({ id: 'exp_skew', trashedAt: now - 11 * 24 * 60 * 60 * 1000 });
    const { prunedCount, remainingSessions } = await pruneExpiredTrash([expired], 'u1', now);
    skew.sec = 0;
    expect(prunedCount).toBe(0);
    expect(remainingSessions.map(x => x.id)).toEqual(['exp_skew']);
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
  });

  // N-50: удаление, которое не прошло, не выдаётся за прошедшее.
  it('pruneExpiredTrash keeps a note whose deletion failed', async () => {
    const now = 1700000000000;
    const old = now - (11 * 24 * 60 * 60 * 1000);
    vi.mocked(StorageService.deleteDocument)
      .mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: true })
      .mockRejectedValueOnce(new Error('idb'));
    const a = makeSession({ id: 'exp_ok', trashedAt: old });
    const b = makeSession({ id: 'exp_fail', trashedAt: old });
    const { prunedCount, remainingSessions } = await pruneExpiredTrash([a, b], 'u1', now);
    expect(prunedCount).toBe(1);
    expect(remainingSessions.map(x => x.id)).toEqual(['exp_fail']);
  });

  it('emptyTrash reports what was really deleted and says «not fully» on a failure', async () => {
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    vi.mocked(StorageService.deleteDocument)
      .mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: true })
      .mockRejectedValueOnce(new Error('idb'));
    const res = await emptyTrash([makeSession({ id: 's1' }), makeSession({ id: 's2' })], 'u1');
    expect(res).toEqual({ successCount: 1, failCount: 1, cloudPending: 0, deletedIds: ['s1'], restoredIds: [] });
    expect(addActivitySpy).toHaveBeenCalledWith('activity_trash_cleared_partial', { success: 1, failed: 1 }, 'warning', 'archive');
  });

  // N-51: заметка удалена, а производные — нет: «удалено навсегда» не пишется.
  it('deleteArchiveSession does not claim «deleted forever» when AI derivatives were left behind', async () => {
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: false, applied: true });
    await deleteArchiveSession(makeSession({ id: 's9' }), 'u1');
    expect(addActivitySpy).not.toHaveBeenCalledWith('activity_note_deleted', undefined, 'info', 'archive');
    expect(addActivitySpy).toHaveBeenCalledWith('activity_note_deleted_derivatives', expect.anything(), 'warning', 'archive');
  });

  // N-66: derivativesOk:false не попадает в deletedIds / prunedCount
  it('emptyTrash treats derivativesOk:false as failure (N-66)', async () => {
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: false, applied: true });
    const res = await emptyTrash([makeSession({ id: 's_der_fail' })], 'u1');
    expect(res.failCount).toBe(1);
    expect(res.successCount).toBe(0);
    expect(res.deletedIds).toEqual([]);
  });

  it('pruneExpiredTrash keeps note when derivativesOk:false (N-66)', async () => {
    const now = 1700000000000;
    const old = now - (11 * 24 * 60 * 60 * 1000);
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: false, applied: true });
    const session = makeSession({ id: 'prune_der_fail', trashedAt: old });
    const { prunedCount, remainingSessions } = await pruneExpiredTrash([session], 'u1', now);
    expect(prunedCount).toBe(0);
    expect(remainingSessions.map(s => s.id)).toEqual(['prune_der_fail']);
  });

  // Дейлик 25.11 (Н-1): облако не приняло — отдельный счёт и строка журнала.
  // Мутации: не считать cloudSynced в emptyTrash / в pruneExpiredTrash — красный.
  it('отказ облака: emptyTrash и pruneExpiredTrash называют отложенное удаление', async () => {
    const addActivitySpy = vi.spyOn(useActivityLogStore.getState(), 'addActivity');
    const refused = { cloudSynced: false, derivativesOk: true, applied: true };
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce({ cloudSynced: true, derivativesOk: true, applied: true }).mockResolvedValueOnce(refused);
    const res = await emptyTrash([makeSession({ id: 's_ok' }), makeSession({ id: 's_wait' })], 'u1');
    expect(res).toEqual({ successCount: 2, failCount: 0, cloudPending: 1, deletedIds: ['s_ok', 's_wait'], restoredIds: [] });
    expect(addActivitySpy).toHaveBeenCalledWith('activity_trash_cloud_pending', { count: 1 }, 'warning', 'archive');

    addActivitySpy.mockClear();
    const now = 1700000000000;
    vi.mocked(StorageService.deleteDocument).mockResolvedValueOnce(refused);
    await pruneExpiredTrash([makeSession({ id: 's_exp', trashedAt: now - 11 * 24 * 60 * 60 * 1000 })], 'u1', now);
    expect(addActivitySpy.mock.calls).toEqual([['activity_trash_cloud_pending', { count: 1 }, 'warning', 'archive']]);
  });
});

// DA-6 (проход 27.11): чистка по снимку удаляла навсегда заметку, восстановленную тем
// временем в соседней вкладке или на другом устройстве. Мутация: снять stillTrashed — красный.
describe('DA-6: корзина перечитывает строку перед удалением', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it.each([
    ['восстановлена', { id: 's1' }],
    ['исчезла', null],
  ])('emptyTrash: заметка %s — не удаляется', async (_n, fresh) => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockResolvedValueOnce(fresh as never);
    const res = await emptyTrash([makeSession({ id: 's1', trashedAt: 1 } as never)], 'u_test_1');
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
    expect(res.deletedIds).toEqual([]);
  });

  it('emptyTrash: строка не прочиталась — не удаляем и называем отказом', async () => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockRejectedValueOnce(new Error('IDB'));
    const res = await emptyTrash([makeSession({ id: 's1', trashedAt: 1 } as never)], 'u_test_1');
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
    expect(res.failCount).toBe(1);
  });

  it('emptyTrash: восстановленная названа вызывающему', async () => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockResolvedValueOnce({ id: 's1' } as never);
    const res = await emptyTrash([makeSession({ id: 's1', trashedAt: 1 } as never)], 'u_test_1');
    expect(res.restoredIds).toEqual(['s1']);
    expect(res.failCount).toBe(0);
  });

  it('pruneExpiredTrash: в снимке просрочена, а свежая строка восстановлена — остаётся', async () => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockResolvedValue({ id: 's1' } as never);
    const now = Date.now();
    const res = await pruneExpiredTrash([makeSession({ id: 's1', trashedAt: now - 11 * 24 * 3600_000 } as never)], 'u_test_1', now);
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
    expect(res.prunedCount).toBe(0);
    expect(res.remainingSessions.map(s => s.id)).toEqual(['s1']);
    vi.mocked(LocalDocumentService.getDocument).mockResolvedValue({ id: 'x', trashedAt: 1 } as never);
  });
});

// Дейлик 29.11 (Н-1): одиночное «Удалить навсегда» шло по снимку корзины и удаляло
// восстановленную тем временем заметку. Мутация: снять перечитку в deleteArchiveSession — красный.
describe('Н-1: одиночное удаление из корзины перечитывает строку', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('заметку восстановили — не удаляется, причина «restored»', async () => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockResolvedValueOnce({ id: 's1' } as never);
    const res = await deleteArchiveSession(makeSession({ id: 's1', trashedAt: 1 } as never), 'u_test_1');
    expect(res).toMatchObject({ applied: false, reason: 'restored' });
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
  });

  it('строка не прочиталась — не удаляется, причина «unreadable»', async () => {
    const { LocalDocumentService } = await import('../../../../core/services/LocalDocumentService');
    vi.mocked(LocalDocumentService.getDocument).mockRejectedValueOnce(new Error('IDB'));
    const res = await deleteArchiveSession(makeSession({ id: 's1', trashedAt: 1 } as never), 'u_test_1');
    expect(res).toMatchObject({ applied: false, reason: 'unreadable' });
    expect(StorageService.deleteDocument).not.toHaveBeenCalled();
  });

  it('контроль: заметка в корзине — удаляется', async () => {
    const res = await deleteArchiveSession(makeSession({ id: 's1', trashedAt: 1 } as never), 'u_test_1');
    expect(res.applied).toBe(true);
    expect(StorageService.deleteDocument).toHaveBeenCalled();
  });
});
