// Дейлик 03.12 Н-2/Н-4. Н-2: удаление с хэш-базой сверяло облако по одной базовой
// строке; у страничной записи её нет — «облака нет», и правка другого устройства
// стиралась вслепую. Н-4: уступившее удаление засчитывалось «выгруженным».
// Мутации: в дренаже вернуть readCloudScalar вместо readCloudRecord — красные кейсы 1, 3;
// вернуть общий `result.synced++` — красный кейс 1.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { LocalStoreSyncManager, cloudBaseOf, cloudFormOf, readPersistedDeletes } from '../LocalStoreSyncService';
import { DataProvider } from '../../data';

const USER = 'u_d03_paged';

vi.mock('../../sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));
vi.mock('../../crypto/cryptoHelpers', async (orig) => ({
  ...(await orig<object>()),
  maybeEncrypt: async (x: unknown) => x,
  getEncryptionEnabled: () => false,
}));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: USER }), getCurrentUserId: () => USER }));
vi.mock('../../storage/localDb', () => ({ getLocalDb: () => Promise.resolve({ get: async () => undefined }) }));

const STORE = 'aiProfileFacets' as const;
const KEY = 'facet_d03';
const SEEN = { id: KEY, label: 'тема', summary: 'то, что видело это устройство', noteIds: ['n1'] };

/** Облако: базовой строки нет, запись лежит двумя страницами без манифеста. */
function cloudPages(record: unknown, stamp = 5_000) {
  const json = JSON.stringify(cloudFormOf(STORE, record));
  const half = Math.ceil(json.length / 2);
  return [json.slice(0, half), json.slice(half)].map((data, i) => ({
    store: STORE, key: `${KEY}#${i}`, stamped_at: stamp, checksum: null,
    payload: { data, updatedAt: 7, totalPages: 2 },
  }));
}

describe('Н-2/Н-4 03.12: удаление страничной записи с хэш-базой', () => {
  let del: ReturnType<typeof vi.spyOn>;
  let pages: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    del = vi.spyOn(DataProvider, 'deleteLocalStoreRecord').mockReset().mockResolvedValue(undefined as never);
    vi.spyOn(DataProvider, 'getLocalStoreRecord').mockReset().mockResolvedValue(null as never);
    pages = vi.spyOn(DataProvider, 'getLocalStoreRecordPages').mockReset().mockResolvedValue([] as never);
  });

  it('страницы с чужой правкой — удаление уступает и не засчитано выгруженным', async () => {
    pages.mockResolvedValue(cloudPages({ ...SEEN, summary: 'правка другого устройства' }) as never);
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(del).not.toHaveBeenCalled();
    expect(res).toMatchObject({ synced: 0, yielded: 1, failed: 0 });
    expect(readPersistedDeletes()).toEqual([]);
  });

  it('КОНТРОЛЬ: страницы — ровно то, что видели, — удаление проходит', async () => {
    pages.mockResolvedValue(cloudPages(SEEN) as never);
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(del).toHaveBeenCalledWith(USER, STORE, KEY);
    expect(res).toMatchObject({ synced: 1, yielded: 0 });
  });

  it('нечитаемые страницы — не «облака нет»: удаление не идёт, ждёт повтора', async () => {
    pages.mockResolvedValue([cloudPages(SEEN)[0]] as never); // вторая страница не легла
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(del).not.toHaveBeenCalled();
    expect(res.synced).toBe(0);
    expect(readPersistedDeletes()).toHaveLength(1);
  });

  it('КОНТРОЛЬ: облако пусто (ни строки, ни страниц) — удаление проходит', async () => {
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(del).toHaveBeenCalledWith(USER, STORE, KEY);
    expect(res).toMatchObject({ synced: 1, yielded: 0 });
  });
});
