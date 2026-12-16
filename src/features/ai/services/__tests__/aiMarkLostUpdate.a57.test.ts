import { describe, it, expect, vi, beforeEach } from 'vitest';

// Пакет 0.11.57 (владелец 16.12): отметка «отправлено в облако» ставилась по снимку
// строки, снятому до выгрузки. Если за время выгрузки заметку разобрали заново,
// отметка возвращала СТАРЫЙ вектор поверх нового, и новый ещё и считался выгруженным.

const UID = 'MARKER_A57_LOST_UPDATE_UID';
const DOC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000057';

const h = vi.hoisted(() => ({ saveEmbedding: vi.fn() }));

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: UID }) }));
vi.mock('@/core/sync/syncHead', () => ({ fetchSyncHead: async () => JSON.stringify({ rev: 1, wiped_at: null }) }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: async (p: Record<string, unknown>) => p,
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
const { AIEmbeddingService } = await import('@/features/ai/services/AIEmbeddingService');

const v = (hash: string, at: number) => ({
  documentId: 'n1', documentUuid: DOC_UUID, vectors: [[at]], model: 'synthetic', dim: 1,
  contentHash: hash, processedAt: at,
});

describe('a57: отметка «выгружено» не затирает свежий разбор', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    const db = await getLocalDb(UID);
    for (const s of ['documents', 'aiEmbeddings'] as const) await db.clear(s);
    await db.put('documents', { id: 'n1', uuid: DOC_UUID, aiProcessed: true } as never);
    await db.put('aiEmbeddings', v('h1', 1) as never);
  });

  it('контроль: без нового разбора — вектор помечен выгруженным', async () => {
    await AIEmbeddingService.syncPendingToCloud();
    expect((await (await getLocalDb(UID)).get('aiEmbeddings', 'n1'))?.cloudSyncedAt).toBeTypeOf('number');
  });

  it('заметку разобрали заново, пока шла выгрузка — новый вектор цел и ждёт выгрузки', async () => {
    h.saveEmbedding.mockImplementationOnce(async () => {
      await (await getLocalDb(UID)).put('aiEmbeddings', v('h2', 2) as never);
    });
    await AIEmbeddingService.syncPendingToCloud();
    const row = await (await getLocalDb(UID)).get('aiEmbeddings', 'n1');
    expect(row?.contentHash, 'старый вектор вернулся поверх нового').toBe('h2');
    expect(row?.cloudSyncedAt, 'новый вектор помечен выгруженным, хотя в облаке старый').toBeUndefined();
  });

  it('то же для «слишком большого» вектора', async () => {
    h.saveEmbedding.mockImplementationOnce(async () => {
      await (await getLocalDb(UID)).put('aiEmbeddings', v('h2', 2) as never);
      throw new Error('document too large');
    });
    await AIEmbeddingService.syncPendingToCloud();
    const row = await (await getLocalDb(UID)).get('aiEmbeddings', 'n1');
    expect(row?.contentHash).toBe('h2');
    expect(row?.cloudSkipped).toBeUndefined();
  });
});
