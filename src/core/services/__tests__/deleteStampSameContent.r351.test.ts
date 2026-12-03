import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { LocalStoreSyncManager, cloudBaseOf, cloudFormOf } from '../LocalStoreSyncService';
import { DataProvider } from '../../data';

const USER = 'u_r351';

vi.mock('../../sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));
vi.mock('../../crypto/cryptoHelpers', async (orig) => ({
  ...(await orig<object>()),
  maybeEncrypt: async (x: unknown) => x,
  getEncryptionEnabled: () => false,
}));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: USER }), getCurrentUserId: () => USER }));
vi.mock('../../storage/localDb', () => ({ getLocalDb: () => Promise.resolve({ get: async () => undefined }) }));


const STORE = 'aiChatMemory' as const;
const KEY = 'mem_r351';
const SEEN = { id: KEY, text: 'то, что видело это устройство', _cloudStampedAt: 100 };

// R35-1 (хвост аудита безопасности 02.12): удаление с отметкой уступало и тогда, когда в
// облаке ровно то, что видело устройство (наша выгрузка дошла без ответа, чужой слепой
// upsert сдвинул только отметку) — запись возвращалась. Теперь при том же содержимом —
// удаление условно по отметке сверенной версии.
// Мутация: снять сверку содержимого при конфликте — красный первый кейс.
describe('R35-1: конфликт по отметке при том же содержимом', () => {
  let ifStamped: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(DataProvider, 'deleteLocalStoreRecord').mockReset().mockResolvedValue(undefined as never);
    vi.spyOn(DataProvider, 'getLocalStoreRecordPages').mockReset().mockResolvedValue([] as never);
    ifStamped = vi.spyOn(DataProvider, 'deleteLocalStoreRecordIfStamped').mockReset()
      .mockImplementation(async (_u, _s, _k, base) => (base === 200 ? { result: 'deleted' } : { result: 'conflict', stampedAt: 200 }) as never);
  });

  const cloudRow = (record: unknown) => ({ store: STORE, key: KEY, stamped_at: 200, checksum: null, payload: { data: JSON.stringify(cloudFormOf(STORE, record)), updatedAt: 2 } });

  it('в облаке то же содержимое под новой отметкой — удалено, не уступило', async () => {
    vi.spyOn(DataProvider, 'getLocalStoreRecord').mockReset().mockResolvedValue(cloudRow(SEEN) as never);
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(ifStamped).toHaveBeenLastCalledWith(USER, STORE, KEY, 200);
    expect(res).toMatchObject({ synced: 1, yielded: 0 });
  });

  it('КОНТРОЛЬ: в облаке чужая правка — уступает', async () => {
    vi.spyOn(DataProvider, 'getLocalStoreRecord').mockReset().mockResolvedValue(cloudRow({ ...SEEN, text: 'правка другого устройства' }) as never);
    const tab = new LocalStoreSyncManager();
    tab.scheduleStoreDelete(STORE, KEY, cloudBaseOf(STORE, SEEN));
    const res = await tab.flushPending(true);
    expect(res).toMatchObject({ synced: 0, yielded: 1 });
  });
});
