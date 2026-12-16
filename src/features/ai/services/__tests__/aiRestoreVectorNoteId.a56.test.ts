import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'guest';
const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, onDecrypt: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/core/data', () => ({
  DataProvider: new Proxy(
    {
      getUserSummaries: async () => [],
      getLocalStoreRecords: async () => [],
      getLocalStoreDeletionsSince: async () => [],
      getUserEmbeddingsPaginated: async () => ({ items: h.rows, readCount: h.rows.length, nextCursorId: undefined }),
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

import { getLocalDb } from '@/core/storage/localDb';
import { restoreAIDataFromCloud } from '@/features/ai/services/AIRestoreService';
import { purgeNoteDerivatives } from '@/core/services/noteDerivativePurge';

beforeEach(async () => {
  localStorage.clear(); h.onDecrypt = undefined;
  h.rows = [{
    id: 'u1', documentId: 'u1', vectorsJson: JSON.stringify([[0.1, 0.2]]),
    model: 'm', dim: 2, contentHash: '', processedAt: 5, schemaV: 1, updatedAt: 5000,
  }];
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'local_n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [], lastSessionAt: 1 } as never);
});

// Аудит 16.12 (Qoder Н-2): облачный вектор лежит под uuid заметки, уборка поднимает местный номер.
describe('a56: догрузка векторов находит заметку и по uuid', () => {
  it('контроль: без уборки вектор приезжает', async () => {
    const res = await restoreAIDataFromCloud(UID);
    expect(res.embeddings).toBe(1);
    expect(await (await getLocalDb(UID)).count('aiEmbeddings')).toBe(1);
  });

  it('скрытие заметки (уборка local_n1) посреди догрузки — вектор заметки не возвращается', async () => {
    h.onDecrypt = async () => {
      const db = await getLocalDb(UID);
      await db.put('documents', { ...(await db.get('documents', 'local_n1'))!, excludedFromAI: true } as never);
      await purgeNoteDerivatives('local_n1', UID);
    };
    const res = await restoreAIDataFromCloud(UID);
    expect(res.embeddings).toBe(0);
    expect(await (await getLocalDb(UID)).count('aiEmbeddings'), 'вектор скрытой заметки вернулся догрузкой').toBe(0);
  });

  it.each(['', 'hash-of-old-text'])('заметка скрыта до догрузки (хэш «%s») — вектор не приезжает', async hash => {
    h.rows[0]!.contentHash = hash;
    const db = await getLocalDb(UID);
    await db.put('documents', { ...(await db.get('documents', 'local_n1'))!, excludedFromAI: true } as never);
    // Видимая заметка — иначе догрузка не начинается вовсе (shouldAutoDownloadVectors).
    await db.put('documents', { id: 'local_n2', uuid: 'u2', title: 't', currentVersion: 1, tags: [], lastSessionAt: 1 } as never);
    const res = await restoreAIDataFromCloud(UID);
    expect(res.embeddings).toBe(0);
    expect(await db.count('aiEmbeddings'), 'вектор скрытой заметки приехал').toBe(0);
  });
});
