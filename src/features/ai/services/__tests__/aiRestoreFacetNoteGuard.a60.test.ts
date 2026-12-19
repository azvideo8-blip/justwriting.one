// Аудит 0.11.60: восстановление грани из облака сверяло страж прохода только со
// «стёрли всё» и до ожидания замка граней. Уборка заметки (скрытие) за время прохода
// не останавливала запись: облачная грань со скрытой заметкой возвращалась на устройство.
// Мутация: снова `run.current()` без номеров заметок грани — красный.
import { it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'a60-restore-facet';
const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>>, onDecrypt: undefined as undefined | (() => void) }));

vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'a60-restore-facet' }) }));
vi.mock('@/core/data', () => ({
  DataProvider: new Proxy(
    {
      getUserSummaries: async () => [],
      getUserEmbeddingsSince: async () => [],
      getLocalStoreRecords: async () => h.records,
      getLocalStoreDeletionsSince: async () => [],
    } as Record<string, unknown>,
    { get: (t: Record<string, unknown>, p: string) => (p in t ? t[p] : async () => undefined) },
  ),
}));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => { const f = h.onDecrypt; h.onDecrypt = undefined; f?.(); return doc; },
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('@/core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

import { getLocalDb } from '@/core/storage/localDb';
import { bumpDerivedGeneration } from '@/core/ai/derivedGeneration';
import { writeFacetStore } from '@/core/services/facetLock';
import { restoreAIDataFromCloud } from '@/features/ai/services/AIRestoreService';

const facet = { id: 'f1', label: 'тема', summary: 'выдуманный пересказ', centroid: [], noteIds: ['n1'], noteCount: 1, chunkCount: 1, firstAt: 0, lastAt: 0, updatedAt: 2000 };

beforeEach(async () => {
  localStorage.clear();
  h.onDecrypt = undefined;
  h.records = [{ store: 'aiProfileFacets', key: 'f1', stamped_at: 5000, payload: { data: JSON.stringify(facet) } }];
  await getLocalDb(UID);
  await writeFacetStore(s => s.clear());
});

it('контроль: без уборки грань приезжает', async () => {
  await restoreAIDataFromCloud(UID);
  expect((await (await getLocalDb(UID)).get('aiProfileFacets', 'f1'))?.noteIds).toEqual(['n1']);
});

it('заметку грани убрали посреди прохода — грань не возвращается', async () => {
  h.onDecrypt = () => bumpDerivedGeneration(UID, 'n1');
  await restoreAIDataFromCloud(UID);
  expect(await (await getLocalDb(UID)).get('aiProfileFacets', 'f1')).toBeUndefined();
});
