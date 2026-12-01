import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

/**
 * 0049 (0.11.33): разборы и векторы забираются по серверной отметке, и эта
 * отметка двигает курсор забора. Разбор, который применить не удалось, держит
 * курсор (как D1-5 у сторов): иначе он больше не приедет до суточного прохода.
 */

const cloud = vi.hoisted(() => ({ summaries: [] as Array<Record<string, unknown>> }));

vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_c33' }) }));
vi.mock('../../../../core/data', () => ({
  DataProvider: new Proxy(
    {
      getUserSummaries: async () => cloud.summaries,
      getLocalStoreRecords: async () => [],
      getUserEmbeddingsSince: async () => [],
    } as Record<string, unknown>,
    { get: (target, prop: string) => (prop in target ? target[prop] : async () => undefined) },
  ),
}));
vi.mock('../../../../core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => {
    if (doc.id === 'bad') throw new Error('битая строка');
    return doc;
  },
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('../../../../core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('../../../../shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../../utils/embeddingIndexer', () => ({ sha256Hex: async (s: string) => s }));

import { getLocalDb } from '../../../../core/storage/localDb';
import { restoreAIDataFromCloud } from '../AIRestoreService';

const row = (id: string, stampedAt: number) => ({ id, documentId: id, summary: 'синтетика', processedAt: 1, stampedAt });

beforeEach(async () => {
  localStorage.clear();
  const db = await getLocalDb();
  await db.clear('aiSummaries');
});

describe('0049: отметка разборов в курсоре забора', () => {
  // Мутация: не класть отметку разбора в derivStamps → курсор 0, красный.
  it('применённый разбор двигает курсор до своей серверной отметки', async () => {
    cloud.summaries = [row('a', 5000)];
    const res = await restoreAIDataFromCloud('u_c33', { sinceMs: 1000 });
    expect(res.summaries).toBe(1);
    expect(res.maxUpdatedAt).toBe(5000);
    expect(res.cursorHeld).toBeUndefined();
  });

  // Мутация: убрать derivFailed → курсор 6000, красный.
  it('неприменённый разбор держит курсор ниже своей отметки', async () => {
    cloud.summaries = [row('bad', 4000), row('b', 6000)];
    const res = await restoreAIDataFromCloud('u_c33', { sinceMs: 1000 });
    expect(res.failed).toBe(1);
    expect(res.maxUpdatedAt).toBeLessThan(4000);
    // Ревью 0.11.33: быстрая полоса по этому признаку не запоминает голову.
    expect(res.cursorHeld).toBe(true);
  });
});
