import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'MARKER_AUD_055_INC_UID';
const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, onDecrypt: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_AUD_055_INC_UID' }) }));
vi.mock('@/core/data', () => ({
  DataProvider: new Proxy(
    {
      getUserSummaries: async () => [],
      getLocalStoreRecords: async () => [],
      getLocalStoreDeletionsSince: async () => [],
      getUserEmbeddingsSince: async () => h.rows,
    } as Record<string, unknown>,
    { get: (t: Record<string, unknown>, p: string) => (p in t ? t[p] : async () => undefined) },
  ),
}));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => { const f = h.onDecrypt; h.onDecrypt = undefined; await f?.(); return doc; },
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('@/core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/features/ai/utils/embeddingIndexer', () => ({ sha256Hex: async (s: string) => s }));

import { getLocalDb } from '@/core/storage/localDb';
import { restoreAIDataFromCloud } from '@/features/ai/services/AIRestoreService';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';

beforeEach(async () => {
  localStorage.clear(); h.onDecrypt = undefined;
  h.rows = [{
    id: 'u1', documentId: 'u1', vectorsJson: JSON.stringify([[0.1, 0.2]]),
    model: 'm', dim: 2, contentHash: '', processedAt: 5, stampedAt: 5000, updatedAt: 5000, schemaV: 1,
  }];
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [], lastSessionAt: 1 } as never);
});

describe('aud 0.11.56: инкрементальная догрузка векторов после стирания', () => {
  it('контроль: без стирания вектор приезжает', async () => {
    const res = await restoreAIDataFromCloud(UID, { sinceMs: 1 });
    expect(res.embeddings).toBe(1);
    expect(await (await getLocalDb(UID)).count('aiEmbeddings')).toBe(1);
  });

  it('«Удалить все данные ИИ» посреди догрузки — вектор со словами заметки не возвращается', async () => {
    h.onDecrypt = () => wipeLocalAiData(UID);
    const res = await restoreAIDataFromCloud(UID, { sinceMs: 1 });
    expect(res.embeddings).toBe(0);
    expect(await (await getLocalDb(UID)).count('aiEmbeddings'), 'стёртый вектор вернулся фоновой догрузкой').toBe(0);
  });
});
