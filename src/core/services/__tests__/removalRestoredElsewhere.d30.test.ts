// Дейлик 30.11, подозрение 2 (владелец: «побеждает восстановление»): «удалить навсегда»
// из корзины ждёт облака, а на другом устройстве заметку тем временем восстановили.
// Дренаж перечитывает облако и восстановленное не сносит. Настоящие StorageService /
// SyncService / LocalDocumentService поверх fake-indexeddb; подменён край облака.
// Мутация: снять проверку fromTrash в дренаже — красный; ставить fromTrash всегда —
// красен случай «корзина не доехала».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const cloud = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  deleteDocument: vi.fn(),
  readFails: false,
}));
vi.mock('../../data', () => ({
  DataProvider: {
    getUserDocuments: async () => cloud.rows,
    getDocument: async (_u: string, id: string) => cloud.rows.find(r => r.id === id) ?? null,
    getDocumentsByUuidsWithDeleted: async (_u: string, ids: string[]) => {
      if (cloud.readFails) throw new Error('сеть');
      return cloud.rows.filter(r => ids.includes(String(r.id)));
    },
    getVersions: async () => [],
    deleteDocument: cloud.deleteDocument,
    updateDocument: vi.fn(async () => undefined),
    deleteSummary: vi.fn(async () => undefined),
    deleteEmbedding: vi.fn(async () => undefined),
    updateProfile: vi.fn(async () => undefined),
  },
}));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { getLocalDb } from '../../storage/localDb';
import { StorageService } from '../StorageService';
import { SyncService } from '../SyncService';
import { setEncryptionEnabled, setProfileLoaded } from '../../crypto/cryptoHelpers';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';
import { DataProvider } from '../../data';
import { LocalStoreSyncService } from '../LocalStoreSyncService';
import { LocalDocumentService } from '../LocalDocumentService';

const U = 'u_rs';
const CLOUD = 'cloud_rs';
const LOCAL = 'loc_rs';
const day = '2026-11-01T12:00:00.000Z';
const cloudRow = (over: object = {}) => ({ id: CLOUD, uuid: CLOUD, userId: U, title: 't', currentVersion: 1, createdAt: day, updatedAt: day, ...over });

async function seedLocal(trashed: boolean, pendingEdit = false, dirtyTrash = false) {
  const db = await getLocalDb(U);
  await db.put('documents', {
    id: LOCAL, uuid: CLOUD, guestId: U, title: 't', linkedCloudId: CLOUD, currentVersion: 1, totalWords: 1, totalDuration: 0,
    sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [], ...(trashed ? { trashedAt: 5 } : {}), ...(dirtyTrash ? { metadataDirtyFields: ['trashedAt'] } : {}),
  } as never);
  if (pendingEdit) await db.put('syncQueue', { id: 'sync_rs', documentId: LOCAL, type: 'document', createdAt: 2, ownerId: U } as never);
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  setProfileLoaded(U, true);
  setEncryptionEnabled(U, false);
  localStorage.setItem(STORAGE_KEYS.AUTO_SYNC_ENABLED(U), 'true');
  const db = await getLocalDb(U);
  for (const s of ['documents', 'versions', 'syncQueue', 'aiDialogues', 'aiSummaries'] as const) await db.clear(s);
  cloud.deleteDocument.mockRejectedValue(new Error('503'));
  cloud.readFails = false;
});

const deleteTasks = async () => (await (await getLocalDb(U)).getAll('syncQueue')).filter(t => t.type === 'delete');

async function deleteOfflineThenDrain() {
  await StorageService.deleteDocument(U, LOCAL, CLOUD);
  expect(await deleteTasks()).toHaveLength(1);
  cloud.deleteDocument.mockReset();
  cloud.deleteDocument.mockResolvedValue(undefined);
  await SyncService.syncPending(U, { force: true });
}

describe('подозрение 2: удаление из корзины против восстановления на другом устройстве', () => {
  it('в облаке заметку восстановили — удаление снято, облако не тронуто', async () => {
    await seedLocal(true);
    cloud.rows = [cloudRow({ trashedAt: day })];
    // Пока удаление ждало, на телефоне восстановили.
    const restore = () => { cloud.rows = [cloudRow({ trashedAt: null })]; };
    await StorageService.deleteDocument(U, LOCAL, CLOUD);
    restore();
    cloud.deleteDocument.mockReset();
    cloud.deleteDocument.mockResolvedValue(undefined);
    await SyncService.syncPending(U, { force: true });
    expect(cloud.deleteDocument).not.toHaveBeenCalled();
    expect(await deleteTasks()).toHaveLength(0);
  });

  it('КОНТРОЛЬ: в облаке всё ещё в корзине — удаляется', async () => {
    await seedLocal(true);
    cloud.rows = [cloudRow({ trashedAt: day })];
    await deleteOfflineThenDrain();
    expect(cloud.deleteDocument).toHaveBeenCalledWith(U, CLOUD);
  });

  it('удаление не из корзины (экран письма) — облако «не в корзине» удалению не мешает', async () => {
    await seedLocal(false);
    cloud.rows = [cloudRow({ trashedAt: null })];
    await deleteOfflineThenDrain();
    expect(cloud.deleteDocument).toHaveBeenCalledWith(U, CLOUD);
  });

  it('корзина этой заметки не доехала до облака — «не в корзине» там не значит «восстановили»', async () => {
    await seedLocal(true, true);
    cloud.rows = [cloudRow({ trashedAt: null })];
    await deleteOfflineThenDrain();
    expect(cloud.deleteDocument).toHaveBeenCalledWith(U, CLOUD);
  });

  // Второй вход: удаление сразу, при сети — эта вкладка ещё не забрала восстановление.
  // Мутация: снять проверку в deleteDocumentUnlocked (StorageService) — красный.
  it('немедленное удаление: в облаке уже восстановили — облако не тронуто', async () => {
    await seedLocal(true);
    cloud.rows = [cloudRow({ trashedAt: null })];
    cloud.deleteDocument.mockResolvedValue(undefined);
    const res = await StorageService.deleteDocument(U, LOCAL, CLOUD);
    expect(cloud.deleteDocument).not.toHaveBeenCalled();
    expect(await deleteTasks()).toHaveLength(0);
    // Мелочь 2 ревью 0.11.32: вызывающий узнаёт, что удаления не было.
    expect(res.restoredElsewhere).toBe(true);
  });

  it('облако не ответило на перечитку — удаление ждёт, не «можно сносить»', async () => {
    await seedLocal(true);
    cloud.rows = [cloudRow({ trashedAt: day })];
    await StorageService.deleteDocument(U, LOCAL, CLOUD);
    const { CloudSyncService } = await import('../CloudSyncService');
    vi.spyOn(CloudSyncService, 'isRestoredInCloud').mockRejectedValueOnce(new Error('network'));
    cloud.deleteDocument.mockReset();
    cloud.deleteDocument.mockResolvedValue(undefined);
    await SyncService.syncPending(U, { force: true });
    expect(cloud.deleteDocument).not.toHaveBeenCalled();
    expect(await deleteTasks()).toHaveLength(1);
  });

  // Ревью 0.11.32 (важная 1): облачная заметка без локальной копии идёт другой веткой
  // (queueCloudRemoval). Мутация: не передать fromTrash в queueCloudRemoval — красный.
  it('облачная заметка без локальной копии: восстановили — удаление снято', async () => {
    cloud.rows = [cloudRow({ trashedAt: day })];
    await StorageService.deleteDocument(U, undefined, CLOUD, { fromTrash: true });
    expect(await deleteTasks()).toHaveLength(1);
    cloud.rows = [cloudRow({ trashedAt: null })];
    cloud.deleteDocument.mockReset();
    cloud.deleteDocument.mockResolvedValue(undefined);
    await SyncService.syncPending(U, { force: true });
    expect(cloud.deleteDocument).not.toHaveBeenCalled();
  });

  // Мелочь 3: корзина помечена «не отправлена», задачи нет (вкладка упала). Мутация:
  // снять проверку metadataDirtyFields — красный.
  it('корзина помечена неотправленной без задачи — удаление не отменяется', async () => {
    await seedLocal(true, false, true);
    cloud.rows = [cloudRow({ trashedAt: null })];
    await deleteOfflineThenDrain();
    expect(cloud.deleteDocument).toHaveBeenCalledWith(U, CLOUD);
  });
});

// Дейлик 02.12 Н-1 (Important): решение «восстановили на другом устройстве»
// принималось ПОСЛЕ стирания — разбор, вектор, хронология, разговоры о живой
// заметке удалялись локально и в облаке. Мутация: убрать предпроверку в
// deleteDocumentUnlocked → красный.
describe('Н-1: восстановленная на другом устройстве — не тронута ни на одном шаге', () => {
  async function seedDialogue() {
    const db = await getLocalDb(U);
    await db.put('aiDialogues', { id: 'dlg_rs', title: 'T', personaId: 'coach', personaName: 'К', personaEmoji: '🎯', createdAt: 1, updatedAt: 2, documentId: LOCAL, messages: [{ role: 'user', content: 'вопрос' }] } as never);
    await db.put('aiSummaries', { documentId: LOCAL, summary: 's', processedAt: 1 } as never);
  }
  it('в облаке восстановили — ни строки, ни производных, ни журнала облачных удалений', async () => {
    await seedLocal(true);
    await seedDialogue();
    cloud.rows = [cloudRow({ trashedAt: null })];
    const res = await StorageService.deleteDocument(U, LOCAL, CLOUD);
    expect(res).toMatchObject({ applied: false, restoredElsewhere: true });
    expect(DataProvider.deleteSummary).not.toHaveBeenCalled();
    expect(DataProvider.deleteEmbedding).not.toHaveBeenCalled();
    expect(LocalStoreSyncService.scheduleStoreDelete).not.toHaveBeenCalled();
    const db = await getLocalDb(U);
    expect(await db.get('documents', LOCAL)).toBeDefined();
    expect(await db.get('aiSummaries', LOCAL)).toBeDefined();
    expect((await db.get('aiDialogues', 'dlg_rs') as { deletedAt?: number } | undefined)?.deletedAt).toBeUndefined();
  });

  // «Нет ответа» ≠ «в корзине». Мутация: на сбое чтения продолжать удаление → красный.
  it('облако не ответило — навсегда не удаляем, ничего не стёрто', async () => {
    await seedLocal(true);
    await seedDialogue();
    cloud.readFails = true;
    const res = await StorageService.deleteDocument(U, LOCAL, CLOUD);
    expect(res).toMatchObject({ applied: false, cloudUnreadable: true });
    const db = await getLocalDb(U);
    expect(await db.get('documents', LOCAL)).toBeDefined();
    expect(await db.get('aiSummaries', LOCAL)).toBeDefined();
    expect(DataProvider.deleteSummary).not.toHaveBeenCalled();
  });

  it('КОНТРОЛЬ: в облаке всё ещё корзина — удаление идёт', async () => {
    await seedLocal(true);
    cloud.rows = [cloudRow({ trashedAt: day })];
    cloud.deleteDocument.mockResolvedValue(undefined);
    const res = await StorageService.deleteDocument(U, LOCAL, CLOUD);
    expect(res.applied).toBe(true);
    expect(cloud.deleteDocument).toHaveBeenCalledWith(U, CLOUD);
  });

  // SYS-1 (02.12): сбой чтения локального состояния — «нет ответа», не «можно удалять».
  // Мутация: на сбое isTrashInCloud продолжать без стража → красный.
  it('локальное состояние не прочиталось — навсегда не удаляем', async () => {
    await seedLocal(true);
    await seedDialogue();
    cloud.rows = [cloudRow({ trashedAt: null })];
    const spy = vi.spyOn(LocalDocumentService, 'isTrashInCloud').mockRejectedValueOnce(new Error('idb'));
    const res = await StorageService.deleteDocument(U, LOCAL, CLOUD);
    expect(res).toMatchObject({ applied: false, cloudUnreadable: true });
    expect(await (await getLocalDb(U)).get('documents', LOCAL)).toBeDefined();
    spy.mockRestore();
  });
});

// EC-4 (исследование 03.12, R5): связь с облаком не прочиталась — это «нет ответа», не
// «облачной копии нет». Прежде локальная строка стиралась без задачи облаку.
// Мутация: вернуть `if (!targetCloudId || lookupFailed) return null` — красный.
describe('EC-4: связь с облаком не прочиталась', () => {
  it('удаление отказано, локальная строка на месте', async () => {
    await seedLocal(true);
    const { LocalStorageService } = await import('../LocalStorageService');
    const spy = vi.spyOn(LocalStorageService, 'getDocument').mockRejectedValueOnce(new Error('idb read failed'));
    const res = await StorageService.deleteDocument(U, LOCAL);
    spy.mockRestore();
    expect(res).toMatchObject({ applied: false, cloudUnreadable: true });
    expect(await (await getLocalDb(U)).get('documents', LOCAL)).toBeDefined();
  });
});
