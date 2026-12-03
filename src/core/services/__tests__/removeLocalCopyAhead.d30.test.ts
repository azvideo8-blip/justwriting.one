// Дейлик 30.11 (Н-1): «Убрать локальную копию» при правках, которых нет в облаке,
// стирала их навсегда (версии и задача очереди уходят одной транзакцией).
// Настоящий StorageService → LocalDocumentService поверх fake-indexeddb.
// Мутация: снять проверку очереди / isTooLargeForSync в removeLocalCopy — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../storage/localDb';

vi.mock('../../data', () => ({ DataProvider: { deleteSummary: vi.fn(async () => undefined), deleteEmbedding: vi.fn(async () => undefined), updateProfile: vi.fn(async () => undefined) } }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u_d30' }) }));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { StorageService } from '../StorageService';

const U = 'u_d30';
const ID = 'loc_d30';

async function seed(over: { queued?: boolean; tooLarge?: boolean; behind?: boolean; locked?: boolean; unlinked?: boolean } = {}) {
  const db = await getLocalDb(U);
  for (const s of ['documents', 'versions', 'syncQueue'] as const) await db.clear(s);
  await db.put('documents', {
    id: ID, guestId: U, title: 't', linkedCloudId: over.unlinked ? '' : 'cloud_d30', currentVersion: 2, totalWords: 3, totalDuration: 0,
    sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 2, tags: [], lastSyncedCloudVersion: over.behind ? 1 : 2, ...(over.tooLarge ? { isTooLargeForSync: true } : {}),
  } as never);
  await db.put('versions', { id: 'v2', documentId: ID, guestId: U, version: 2, content: 'MARKER_D30_UNSENT', wordCount: 1, duration: 1, wpm: 1, savedAt: 2, sessionStartedAt: 2 } as never);
  if (over.queued) await db.put('syncQueue', { id: 'q1', documentId: ID, type: 'document', createdAt: 2, ownerId: U } as never);
  if (over.locked) await db.put('syncQueue', { id: `lock_cloud_${ID}`, documentId: ID, type: 'document', createdAt: Date.now(), ownerToken: 'other-tab' } as never);
}

describe('Н-1: локальная копия убирается, только если облако её догнало', () => {
  beforeEach(() => vi.clearAllMocks());

  it('правка в очереди — отказ, версия на месте', async () => {
    await seed({ queued: true });
    const res = await StorageService.removeLocalCopy(ID, U);
    expect(res.refused).toBe('local_ahead');
    const db = await getLocalDb(U);
    expect((await db.get('versions', 'v2'))?.content).toBe('MARKER_D30_UNSENT');
    expect(await db.get('syncQueue', 'q1')).toBeDefined();
  });

  it('заметка выше лимита облака — отказ', async () => {
    await seed({ tooLarge: true });
    const res = await StorageService.removeLocalCopy(ID, U);
    expect(res.refused).toBe('too_large');
    expect(await (await getLocalDb(U)).get('documents', ID)).toBeDefined();
  });

  // Ревью 0.11.31: идущая выгрузка держит только замок, задачи нет; вкладка упала между
  // сохранением и постановкой — задачи нет, но версия впереди облачной.
  // Мутации: снять замок вокруг проверки / снять сравнение версий — красный.
  it.each([['идёт выгрузка (замок занят)', { locked: true }], ['версия впереди облачной без задачи', { behind: true }]])('%s — отказ', async (_n, over) => {
    await seed(over);
    const res = await StorageService.removeLocalCopy(ID, U);
    expect(res.refused).toBe('local_ahead');
    expect((await (await getLocalDb(U)).get('versions', 'v2'))?.content).toBe('MARKER_D30_UNSENT');
  });

  // EC-2 (исследование 03.12, Т-1): облачную копию убрали в другой вкладке (unlinkFromCloud:
  // linkedCloudId '') или забор принёс надгробие, пока открыт диалог, — копия последняя.
  // Мутация: снять проверку linkedCloudId в removeLocalCopy — красный.
  it('облачной копии больше нет — отказ last_copy, текст на месте', async () => {
    await seed({ unlinked: true });
    const res = await StorageService.removeLocalCopy(ID, U);
    expect(res.refused).toBe('last_copy');
    expect((await (await getLocalDb(U)).get('versions', 'v2'))?.content).toBe('MARKER_D30_UNSENT');
  });

  it('КОНТРОЛЬ: облако догнало — копия убрана', async () => {
    await seed();
    const res = await StorageService.removeLocalCopy(ID, U);
    expect(res.removed).toBe(true);
    expect(await (await getLocalDb(U)).get('documents', ID)).toBeUndefined();
  });
});
