import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

/**
 * R35-2 (хвост аудита 02.12): отметка журнала удалений, вставшая между чтением журнала
 * и чтением записей, уходила под курсор (записи новее двигали его дальше) и ждала
 * суточного полного прохода — удалённая на другом устройстве запись жила здесь.
 * Теперь журнал читается ещё раз после записей.
 * Мутация: убрать второе чтение журнала — красный.
 */
const UID = 'u_r352';
const j = vi.hoisted(() => ({ reads: 0 }));

vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_r352' }) }));
vi.mock('../../../../core/data', () => ({
  DataProvider: new Proxy(
    {
      // Первое чтение — пусто; отметка встаёт, пока читаются записи.
      getLocalStoreDeletionsSince: async () => (++j.reads === 1 ? [] : [{ store: 'aiChatMemory', key: 'mem_gone', stamped_at: 3100 }]),
      getLocalStoreRecords: async () => [
        { store: 'aiChatMemory', key: 'mem_new', stamped_at: 3000, payload: { updatedAt: 3000, data: JSON.stringify({ id: 'mem_new', kind: 'fact', text: 'синтетика', createdAt: 3000, updatedAt: 3000 }) } },
      ],
      getLocalStoreRecord: async () => null,
    } as Record<string, unknown>,
    { get: (target, prop: string) => (prop in target ? target[prop] : async () => undefined) },
  ),
}));
vi.mock('../../../../core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => doc,
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('../../../../core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../utils/embeddingIndexer', () => ({ sha256Hex: async (s: string) => s }));

import { getLocalDb, resetDbInstance } from '../../../../core/storage/localDb';
import { restoreAIDataFromCloud } from '../AIRestoreService';
import { pullSince } from '../pullCursor';

beforeEach(async () => {
  resetDbInstance();
  localStorage.clear();
  localStorage.setItem(`ai_sync_pending_upserts:${UID}`, '[]');
  localStorage.setItem(`ai_sync_pending_deletes:${UID}`, '[]');
  j.reads = 0;
  const db = await getLocalDb(UID);
  await db.clear('aiChatMemory');
  await db.put('aiChatMemory', { id: 'mem_gone', kind: 'fact', text: 'удалено на другом устройстве', createdAt: 1, updatedAt: 1 } as never);
});

describe('R35-2: отметка журнала между двумя запросами', () => {
  it('удалённая на другом устройстве запись убрана тем же проходом', async () => {
    const res = await restoreAIDataFromCloud(UID, { sinceMs: pullSince(1000) });
    // Ревью 0.11.36: отметка второго чтения (3100, позже записей) курсор не двигает —
    // иначе запись, изменённая между 3000 и 3100, осталась бы за курсором.
    // Мутация: считать отметку второго чтения в курсор — красный.
    expect(res.maxUpdatedAt).toBeLessThan(3100);
    expect(await (await getLocalDb(UID)).get('aiChatMemory', 'mem_gone')).toBeUndefined();
  });
});
