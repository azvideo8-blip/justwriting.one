// Дейлик 29.11 (Н-3): ручная «Синхронизировать данные ИИ» выгружала сводку и вектор
// (с кусками текста) скрытой от ИИ заметки. Правило — в самих выгрузках, где сходятся
// все входы. Мутация: снять проверку скрытия в saveSummaryToCloud/saveEmbeddingToCloud — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const cloud = vi.hoisted(() => ({ saveSummary: vi.fn(async () => undefined), saveEmbedding: vi.fn(async () => undefined) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/data', () => ({ DataProvider: cloud }));
vi.mock('../../../../core/crypto/cryptoHelpers', async importActual => ({
  ...(await importActual<object>()),
  maybeEncrypt: vi.fn(async (payload: Record<string, unknown>) => payload),
}));

import { saveSummaryToCloud } from '../AISummaryService';
import { saveEmbeddingToCloud } from '../AIEmbeddingService';
import { getLocalDb } from '../../../../core/storage/localDb';

const U = 'u_n3';
const doc = (hidden: boolean) => ({
  id: 'd1', uuid: 'uuid_d1', linkedCloudId: 'uuid_d1', guestId: U, title: 'd1', currentVersion: 1, totalWords: 1,
  totalDuration: 0, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [], excludedFromAI: hidden,
});
const summary = { documentId: 'd1', documentUuid: 'uuid_d1', tone: '', frequentWords: [], insights: ['MARKER_N3'], themes: [], extractedFacts: [], processedAt: 1 };
const emb = { documentId: 'd1', documentUuid: 'uuid_d1', vectors: [[1, 0]], chunkTexts: ['MARKER_N3 кусок'], model: 'm', dim: 2, contentHash: 'h', processedAt: 1, schemaV: 1 };

beforeEach(async () => {
  vi.clearAllMocks();
  const db = await getLocalDb(U);
  await db.clear('documents');
});

describe('Н-3: производные скрытой заметки в облако не уходят', () => {
  it.each([[true, false], [false, true]])('скрыта=%s → выгружено=%s', async (hidden, uploaded) => {
    const db = await getLocalDb(U);
    await db.put('documents', doc(hidden) as never);
    // Выгружается только строка, что лежит в базе (аудит 0.11.58, Н-F).
    await db.put('aiSummaries', summary as never);
    await db.put('aiEmbeddings', emb as never);
    const s = saveSummaryToCloud(U, summary as never);
    const e = saveEmbeddingToCloud(U, emb as never);
    if (uploaded) {
      await s; await e;
      expect(cloud.saveSummary).toHaveBeenCalled();
      expect(cloud.saveEmbedding).toHaveBeenCalled();
    } else {
      await expect(s).rejects.toThrow();
      await expect(e).rejects.toThrow();
      expect(cloud.saveSummary).not.toHaveBeenCalled();
      expect(cloud.saveEmbedding).not.toHaveBeenCalled();
    }
  });
});
