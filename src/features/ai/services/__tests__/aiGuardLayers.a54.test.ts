// Аудит 15.12 (Н-4): вторые слои стража производных держатся тестом — стирание
// посреди шифрования сводки и посреди облачной записи вектора.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const UID = 'MARKER_A54_GUARD_LAYERS_UID';
const DOC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000054';

const h = vi.hoisted(() => ({
  saveSummary: vi.fn(),
  saveEmbedding: vi.fn(),
  onEncrypt: undefined as undefined | (() => void),
}));

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: UID }) }));
vi.mock('@/core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: async (p: Record<string, unknown>) => { const f = h.onEncrypt; h.onEncrypt = undefined; f?.(); return p; },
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
import { AIEmbeddingService } from '@/features/ai/services/AIEmbeddingService';

beforeEach(async () => {
  vi.clearAllMocks();
  h.onEncrypt = undefined;
  localStorage.clear();
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: DOC_UUID, title: 't', currentVersion: 1, tags: [] } as never);
});

describe('a54: вторые слои стража', () => {
  it('сводка: уборка во время шифрования — в облако не пишется', async () => {
    const guard = derivedWriteGuard(UID, ['n1']);
    h.onEncrypt = () => bumpDerivedGeneration(UID, 'n1');
    await saveSummaryToCloud(UID, { documentId: 'n1', documentUuid: DOC_UUID, summary: 's', processedAt: 1 } as never, guard);
    expect(h.saveSummary).not.toHaveBeenCalled();
  });

  it('контроль: без уборки сводка уходит в облако', async () => {
    // Выгружается только строка, что лежит в базе (аудит 0.11.58, Н-F).
    await (await getLocalDb(UID)).put('aiSummaries', { documentId: 'n1', documentUuid: DOC_UUID, summary: 's', processedAt: 1 } as never);
    await saveSummaryToCloud(UID, { documentId: 'n1', documentUuid: DOC_UUID, summary: 's', processedAt: 1 } as never, derivedWriteGuard(UID, ['n1']));
    expect(h.saveSummary).toHaveBeenCalledTimes(1);
  });

  it('вектор: стирание во время облачной записи — на устройство не возвращается', async () => {
    const db = await getLocalDb(UID);
    const guard = derivedWriteGuard(UID, ['n1']);
    h.saveEmbedding.mockImplementationOnce(async () => {
      bumpDerivedGeneration(UID);
      await db.clear('aiEmbeddings');   // как wipeLocalAiData
    });
    await AIEmbeddingService.save({ documentId: 'n1', vectors: [[0.1]], model: 'm', dim: 1, contentHash: 'h', processedAt: 1 } as never, guard);
    expect(h.saveEmbedding).toHaveBeenCalledTimes(1);
    expect(await db.count('aiEmbeddings')).toBe(0);
  });
});
