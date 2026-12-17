import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AIEmbeddingService, markCloudFresh } from '../AIEmbeddingService';

// 0054: выгрузка разборов сверяет отметку «данные ИИ стёрты»; здесь сервер её не ставил.
const headMock = vi.hoisted(() => ({ fn: vi.fn(async () => '{}') }));
vi.mock('../../../../core/sync/syncHead', () => ({ fetchSyncHead: () => headMock.fn() }));
vi.mock('../../../../core/auth', () => ({
  getCurrentUser: vi.fn(() => ({ uid: 'u1' })),
}));
vi.mock('../../../../core/data', () => ({
  DataProvider: {
    saveEmbedding: vi.fn(async () => undefined),
  },
}));
vi.mock('../../../../core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: vi.fn(async (doc: Record<string, unknown>) => ({ ...doc, _encrypted: true })),
  maybeDecrypt: vi.fn(async (doc: Record<string, unknown>) => doc),
  getEncryptionEnabled: vi.fn(() => false),
}));
vi.mock('../../../../core/sync/cloudSyncEnabled', () => ({
  cloudSyncEnabled: vi.fn(() => true),
}));

// Инструментированная fake-IDB: считаем «тяжёлые» чтения — записи, у которых
// в руках оказался векторный payload. Проход не должен читать свежие записи
// целиком; свежесть берётся из реестра (localStorage).
let embeddingRows: Map<string, Record<string, unknown>>;
let documentRows: Map<string, Record<string, unknown>>;
let deserializedCount: number;

vi.mock('../../../../core/storage/localDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../core/storage/localDb')>();
  return {
    ...actual,
    getLocalDb: vi.fn(async () => {
      const db = {
      getAllKeys: async (_s: string) => [...embeddingRows.keys()],
      // Заглушка теперь различает сторы. Раньше get() отдавал строку из
      // embeddingRows на ЛЮБОЙ стор, поэтому запрос документа возвращал
      // эмбеддинг — и тест не мог выразить то, что проверяет RLS: выгрузка
      // ключуется documents.uuid, а без документа её быть не должно.
      get: async (store: string, k: string) => {
        if (store === 'documents') return documentRows.get(k);
        const row = embeddingRows.get(k);
        if (row && Array.isArray(row.vectors)) deserializedCount++;
        return row;
      },
      // Перечитка «запись ещё есть» (ревью 03.12, M1) — только ключ, без векторов.
      getKey: async (_s: string, k: string) => (embeddingRows.has(k) ? k : undefined),
      getAll: async (_s: string) => {
        // Полное чтение — то, чего быть не должно: тянет все векторы разом.
        for (const row of embeddingRows.values()) {
          if (Array.isArray(row.vectors)) deserializedCount++;
        }
        return [...embeddingRows.values()];
      },
      put: async (store: string, v: Record<string, unknown>) => {
        if (store === 'documents') { documentRows.set(v.id as string, v); return; }
        embeddingRows.set(v.documentId as string, v);
      },
      // save() проверяет видимость заметки и пишет одной транзакцией (ревью AP2).
      transaction: () => ({
        objectStore: (store: string) => ({
          get: (k: string) => db.get(store, k),
          put: (v: Record<string, unknown>) => db.put(store, v),
        }),
        done: Promise.resolve(),
      }),
      };
      return db;
    }),
  };
});

const fresh = (id: string) => ({
  documentId: id, cloudSyncedAt: Date.now(), vectors: [[0.1]], vectorsJson: '[[0.1]]',
  chunkTexts: [], chunkTextsJson: '[]', model: 'm', dim: 2, contentHash: 'h', processedAt: 1,
});
// У каждого эмбеддинга должен быть документ с каноническим uuid — без него
// выгрузка не делается вовсе (RLS: document_id = documents.uuid).
const seedDoc = (id: string) => documentRows.set(id, { id, uuid: `uuid-${id}` });

const stale = (id: string) => ({
  documentId: id, vectors: [[0.2]], vectorsJson: '[[0.2]]',
  chunkTexts: [], chunkTextsJson: '[]', model: 'm', dim: 2, contentHash: 'h', processedAt: 1,
});

describe('syncPendingToCloud — чтение пропорционально устаревшим (AUD-8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deserializedCount = 0;
    embeddingRows = new Map();
    documentRows = new Map();
    localStorage.clear();
  });

  it('свежие по реестру записи не читаются вовсе, устаревшие — выгружаются', async () => {
    for (let i = 0; i < 200; i++) embeddingRows.set(`d${i}`, fresh(`d${i}`));
    embeddingRows.set('stale1', stale('stale1'));
    embeddingRows.set('stale2', stale('stale2'));
    seedDoc('stale1'); seedDoc('stale2');
    // Свежесть уже известна (обычный случай после первого прохода/выгрузки).
    for (let i = 0; i < 200; i++) markCloudFresh(`d${i}`);

    const res = await AIEmbeddingService.syncPendingToCloud();

    expect(res.pending).toBe(2);
    expect(res.synced).toBe(2);
    // Векторный payload оказался в руках только у 2 устаревших записей: по чтению на
    // выгрузку и по перечитке версии перед отправкой (аудит 0.11.57) — 2 × 2, не все 202.
    expect(deserializedCount).toBe(4);
  });

  // 0054. Мутация: убрать сверку отметки в syncPendingToCloud → красный (выгрузка без ответа).
  it('голова не прочиталась — отставшие векторы не выгружаются (стирание могло быть)', async () => {
    embeddingRows.set('stale1', stale('stale1'));
    seedDoc('stale1');
    headMock.fn.mockRejectedValueOnce(new Error('сеть'));
    const res = await AIEmbeddingService.syncPendingToCloud();
    expect(res.synced).toBe(0);
    const { DataProvider } = await import('../../../../core/data');
    expect(DataProvider.saveEmbedding).not.toHaveBeenCalled();
  });

  it('нет устаревших — ни один векторный payload не читается', async () => {
    for (let i = 0; i < 50; i++) {
      embeddingRows.set(`d${i}`, fresh(`d${i}`));
      markCloudFresh(`d${i}`);
    }
    const res = await AIEmbeddingService.syncPendingToCloud();
    expect(res.pending).toBe(0);
    expect(deserializedCount).toBe(0);
  });

  it('после выгрузки запись попадает в реестр и на следующем проходе не читается', async () => {
    embeddingRows.set('stale1', stale('stale1'));
    seedDoc('stale1');

    const first = await AIEmbeddingService.syncPendingToCloud();
    expect(first.synced).toBe(1);

    deserializedCount = 0;
    const second = await AIEmbeddingService.syncPendingToCloud();
    expect(second.pending).toBe(0);
    expect(deserializedCount).toBe(0);
  });

  it('save() при недоступном облаке снимает пометку свежести: заметка снова выгружается', async () => {
    // Облако падает (не oversized, не ENCRYPT_REQUIRED) — выгрузки нет,
    // свежесть не восстанавливается.
    vi.mocked((await import('../../../../core/data')).DataProvider.saveEmbedding)
      .mockRejectedValueOnce(new Error('network down'));
    embeddingRows.set('doc1', fresh('doc1'));
    seedDoc('doc1');
    markCloudFresh('doc1');

    await AIEmbeddingService.save(stale('doc1') as never);

    deserializedCount = 0;
    const res = await AIEmbeddingService.syncPendingToCloud();
    expect(res.pending).toBeGreaterThanOrEqual(1);
    expect(deserializedCount).toBeGreaterThanOrEqual(1);
  });
});
