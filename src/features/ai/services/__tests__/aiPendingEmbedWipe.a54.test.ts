import { describe, it, expect, vi, beforeEach } from 'vitest';

const UID = 'MARKER_A54_PENDING_EMBED_UID';
const MARK = '2026-12-15T12:00:00.123456+00:00';
const DOC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';

const h = vi.hoisted(() => ({
  saveEmbedding: vi.fn(),
  onEncrypt: undefined as undefined | (() => Promise<void>),
}));

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: UID }) }));
vi.mock('@/core/sync/syncHead', () => ({ fetchSyncHead: async () => JSON.stringify({ rev: 1, wiped_at: null }) }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: async (p: Record<string, unknown>) => { await h.onEncrypt?.(); return p; },
  maybeDecrypt: async (p: Record<string, unknown>) => p,
  getEncryptionEnabled: () => false,
  DecryptionError: class extends Error {},
}));
vi.mock('@/core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('@/core/data', () => ({
  DataProvider: {
    saveEmbedding: (...a: unknown[]) => h.saveEmbedding(...a),
    listTombstonedDocumentUuids: async () => [],
  },
}));

const { getLocalDb } = await import('@/core/storage/localDb');
const { applyAiWipeMark } = await import('@/features/ai/services/aiWipeMark');
const { AIEmbeddingService } = await import('@/features/ai/services/AIEmbeddingService');

// Аудит 15.12 (Н-2 Qoder / Н-1 Claude): выгрузка отставших векторов — третий вход
// записи вектора; стирание посреди шифрования не должно вернуть вектор ни в облако,
// ни на устройство.
describe('a54: syncPendingToCloud после «Удалить все данные ИИ»', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    h.onEncrypt = undefined;
    localStorage.clear();
    const db = await getLocalDb(UID);
    for (const s of ['documents', 'aiSummaries', 'aiEmbeddings', 'aiPortrait', 'aiChatMemory'] as const) await db.clear(s);
    await db.put('documents', { id: 'n1', uuid: DOC_UUID, aiProcessed: true } as never);
    await db.put('aiEmbeddings', {
      documentId: 'n1', documentUuid: DOC_UUID, vectors: [[0.1]], model: 'synthetic', dim: 1,
      contentHash: 'h1', processedAt: 1,
    } as never);
  });

  it('контроль: без стирания вектор выгружается и помечается', async () => {
    const r = await AIEmbeddingService.syncPendingToCloud();
    const db = await getLocalDb(UID);
    expect(h.saveEmbedding).toHaveBeenCalledTimes(1);
    expect(r.synced).toBe(1);
    expect((await db.get('aiEmbeddings', 'n1'))?.cloudSyncedAt).toBeTypeOf('number');
  });

  it('embeddings planned before wipe are neither uploaded to cloud nor restored locally', async () => {
    h.onEncrypt = async () => {
      h.onEncrypt = undefined;
      await applyAiWipeMark(UID, JSON.stringify({ rev: 2, wiped_at: MARK }));
    };
    await AIEmbeddingService.syncPendingToCloud();
    const db = await getLocalDb(UID);
    const left = await db.count('aiEmbeddings');
    expect.soft(h.saveEmbedding, 'embedding of erased note uploaded to cloud after wipe').not.toHaveBeenCalled();
    expect.soft(left, 'embedding restored locally after wipe').toBe(0);
  });

  it('стирание во время облачной записи: вектор не возвращается на устройство', async () => {
    h.saveEmbedding.mockImplementationOnce(async () => {
      await applyAiWipeMark(UID, JSON.stringify({ rev: 2, wiped_at: MARK }));
    });
    await AIEmbeddingService.syncPendingToCloud();
    const db = await getLocalDb(UID);
    expect(await db.count('aiEmbeddings')).toBe(0);
  });

  // Аудит 15.12-2 (Н-3): ветка «вектор слишком большой» — стирание во время отказа
  // облака. Мутация: снять `if (!guard.current()) continue` в oversized-ветке → красный.
  it('слишком большой вектор: стирание во время отказа облака — вектор не возвращается', async () => {
    h.saveEmbedding.mockImplementationOnce(async () => {
      await applyAiWipeMark(UID, JSON.stringify({ rev: 2, wiped_at: MARK }));
      throw new Error('document too large');
    });
    await AIEmbeddingService.syncPendingToCloud();
    expect(await (await getLocalDb(UID)).count('aiEmbeddings')).toBe(0);
  });
});
