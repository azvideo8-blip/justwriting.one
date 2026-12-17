// Аудит 0.11.58 (Н-F): уборка заметки поднимает поколение ДО удаления строк, поэтому
// выгрузка, взявшая страж между подъёмом и удалением, его проходит. Строка, которой
// уже нет в базе, в облако не уходит (`isLatestVersion`: «строки нет» — отказ).
import 'fake-indexeddb/auto';
import { it, expect, vi, beforeEach } from 'vitest';

const UID = 'MARKER_A58_DELETED_ROW_UID';
const DOC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000058';
const h = vi.hoisted(() => ({ saveSummary: vi.fn(), saveEmbedding: vi.fn(), onEncrypt: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: UID }) }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: async (p: Record<string, unknown>) => { const f = h.onEncrypt; h.onEncrypt = undefined; await f?.(); return p; },
  maybeDecrypt: async (p: Record<string, unknown>) => p,
  getEncryptionEnabled: () => false,
  DecryptionError: class extends Error {},
}));
vi.mock('@/core/data', () => ({
  DataProvider: {
    saveSummary: (...a: unknown[]) => h.saveSummary(...a),
    saveEmbedding: (...a: unknown[]) => h.saveEmbedding(...a),
  },
}));

import { getLocalDb } from '@/core/storage/localDb';
import { bumpDerivedGeneration, derivedWriteGuard } from '@/core/ai/derivedGeneration';
import { saveSummaryToCloud } from '@/features/ai/services/AISummaryService';
import { saveEmbeddingToCloud } from '@/features/ai/services/AIEmbeddingService';

const summary = { documentId: 'n1', documentUuid: DOC_UUID, summary: 's', processedAt: 1, contentHash: 'h' };
const emb = { documentId: 'n1', documentUuid: DOC_UUID, vectors: [[1, 0]], chunkTexts: ['кусок'], model: 'm', dim: 2, contentHash: 'h', processedAt: 1, schemaV: 1 };

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: DOC_UUID, title: 't', currentVersion: 1, tags: [] } as never);
  await db.put('aiSummaries', summary as never);
  await db.put('aiEmbeddings', emb as never);
});

it.each([
  ['разбор', 'aiSummaries', () => saveSummaryToCloud(UID, summary as never, derivedWriteGuard(UID, ['n1'])), () => h.saveSummary],
  ['вектор', 'aiEmbeddings', () => saveEmbeddingToCloud(UID, emb as never, derivedWriteGuard(UID, ['n1'])), () => h.saveEmbedding],
] as const)('%s удалённой заметки: строка снесена после подъёма поколения — в облако не уходит', async (_n, store, send, cloud) => {
  bumpDerivedGeneration(UID, 'n1'); // уборка: поколение поднято, строки ещё на месте
  h.onEncrypt = async () => { await (await getLocalDb(UID)).delete(store, 'n1'); }; // шаг 1 удаления, пока шифруем
  await send();
  expect(cloud()).not.toHaveBeenCalled();
});

it('контроль: строка на месте — уходит', async () => {
  await saveSummaryToCloud(UID, summary as never, derivedWriteGuard(UID, ['n1']));
  expect(h.saveSummary).toHaveBeenCalledTimes(1);
});
