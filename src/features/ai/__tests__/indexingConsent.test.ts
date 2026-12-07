import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../core/storage/localDb';
import { AIService } from '../services/AIService';
import { AIEmbeddingService } from '../services/AIEmbeddingService';
import { indexDocument, indexPending, CURRENT_EMBED_MODEL, CURRENT_EMBED_DIM, CURRENT_EMBED_SCHEMA } from '../utils/embeddingIndexer';
import { searchNotes } from '../utils/noteRetriever';
import { findRelatedNotes } from '../utils/relatedNotes';
import { AICommitmentService } from '../services/AICommitmentService';
import {
  getIndexingConsent,
  setIndexingConsent,
  hasIndexingConsent,
} from '../../../core/ai/indexingConsent';

const USER = 'user_d427_test';

vi.mock('../../../core/auth', () => ({
  getCurrentUser: () => ({ uid: USER }),
}));

vi.mock('../../auth/services/AuthService', () => ({
  getCurrentUser: () => ({ uid: USER }),
}));

describe('D4.27 — Indexing Consent Contract', () => {
  let embedSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    setIndexingConsent(USER, 'unanswered');

    embedSpy = vi.spyOn(AIService, 'embed').mockResolvedValue({
      ok: true,
      model: CURRENT_EMBED_MODEL,
      dim: CURRENT_EMBED_DIM,
      vectors: [[0.1, 0.2, 0.3, 0.4]],
      chunks: ['Sample chunk text'],
    } as never);

    const db = await getLocalDb();
    await db.clear('documents');
    await db.clear('versions');
    await db.clear('aiEmbeddings');
    await db.clear('aiSummaries');

    // Seed document with version
    await db.put('documents', {
      id: 'doc_1',
      title: 'Дневник разработчика',
      lastSessionAt: Date.now(),
      aiProcessed: false,
    } as never);
    await db.put('versions', {
      id: 'v1',
      documentId: 'doc_1',
      version: 1,
      content: 'Сегодня я изучал архитектуру поисковых индексов и векторных эмбеддингов.',
    } as never);
    // AN-1: вектор строится только у разобранной заметки.
    await db.put('aiSummaries', { documentId: 'doc_1', summary: 'суть', processedAt: 1 } as never);
  });

  it('1. With no answer recorded (unanswered), NO embedding request is made for indexing', async () => {
    expect(getIndexingConsent(USER)).toBe('unanswered');
    expect(hasIndexingConsent(USER)).toBe(false);

    const res = await indexDocument('doc_1');
    expect(res).toBe('skip');
    expect(embedSpy).not.toHaveBeenCalled();

    const pendingRes = await indexPending();
    expect(pendingRes.ok).toBe(0);
    expect(pendingRes.skipped).toBeGreaterThan(0);
    expect(embedSpy).not.toHaveBeenCalled();
  });

  it('2. With no answer recorded (unanswered), search falls back to keyword matching without network embedding calls', async () => {
    expect(getIndexingConsent(USER)).toBe('unanswered');

    const results = await searchNotes('архитектуру');
    expect(embedSpy).not.toHaveBeenCalled();
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.documentId).toBe('doc_1');
  });

  it('3. With no answer recorded (unanswered), findRelatedNotes with text does not call embed', async () => {
    const related = await findRelatedNotes({ text: 'поисковые индексы' });
    expect(related).toEqual([]);
    expect(embedSpy).not.toHaveBeenCalled();
  });

  it('4. After refusal, search returns keyword results and NO indexing happens', async () => {
    setIndexingConsent(USER, 'refused');
    expect(getIndexingConsent(USER)).toBe('refused');
    expect(hasIndexingConsent(USER)).toBe(false);

    const indexRes = await indexDocument('doc_1');
    expect(indexRes).toBe('skip');
    expect(embedSpy).not.toHaveBeenCalled();

    const searchResults = await searchNotes('эмбеддингов');
    expect(searchResults.length).toBeGreaterThan(0);
    expect(searchResults[0]?.documentId).toBe('doc_1');
    expect(embedSpy).not.toHaveBeenCalled();
  });

  it('5. Refusal leaves existing embeddings in place', async () => {
    // Manually put an existing embedding
    await AIEmbeddingService.save({
      documentId: 'doc_1',
      vectors: [[0.5, 0.5, 0.5, 0.5]],
      chunkTexts: ['Sample chunk'],
      model: CURRENT_EMBED_MODEL,
      dim: CURRENT_EMBED_DIM,
      contentHash: 'some_hash',
      processedAt: Date.now(),
      schemaV: CURRENT_EMBED_SCHEMA,
    });

    setIndexingConsent(USER, 'refused');

    const existing = await AIEmbeddingService.get('doc_1');
    expect(existing).toBeDefined();
    expect(existing?.vectors?.[0]).toEqual([0.5, 0.5, 0.5, 0.5]);
  });

  it('6. After agreement, indexing proceeds and calls embedding provider', async () => {
    setIndexingConsent(USER, 'granted');
    expect(getIndexingConsent(USER)).toBe('granted');
    expect(hasIndexingConsent(USER)).toBe(true);

    const res = await indexDocument('doc_1');
    expect(res).toBe('ok');
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy).toHaveBeenCalledWith({
      content: 'Сегодня я изучал архитектуру поисковых индексов и векторных эмбеддингов.',
    });

    const stored = await AIEmbeddingService.get('doc_1');
    expect(stored).toBeDefined();
    expect(stored?.model).toBe(CURRENT_EMBED_MODEL);
  });

  it('7. When embed fails with BULK_LIMIT, indexDocument returns "daily" and indexPending stops with stopped: "daily"', async () => {
    setIndexingConsent(USER, 'granted');
    embedSpy.mockResolvedValue({ ok: false, error: 'BULK_LIMIT' });

    const res = await indexDocument('doc_1');
    expect(res).toBe('daily');

    const pendingRes = await indexPending();
    expect(pendingRes.stopped).toBe('daily');
  });

  // Досмотр 0.11.43 (07.12): остановку прохода на отказе поставщика (402 → UPSTREAM_QUOTA)
  // не держал ни один тест. Мутация: снять `|| result === 'provider'` в runIndex — красный.
  it('7b. When embed fails with UPSTREAM_QUOTA, indexPending stops with stopped: "provider"', async () => {
    setIndexingConsent(USER, 'granted');
    embedSpy.mockResolvedValue({ ok: false, error: 'UPSTREAM_QUOTA' });

    const pendingRes = await indexPending();
    expect(pendingRes.stopped).toBe('provider');
  });

  it('8. D-25: AICommitmentService.upsertCommitments does NOT call AIService.embed when indexing consent is not granted', async () => {
    setIndexingConsent(USER, 'unanswered');
    expect(hasIndexingConsent(USER)).toBe(false);

    await AICommitmentService.upsertCommitments('doc_1', ['Купить молоко', 'Сделать зарядку'], '2026-09-23');

    expect(embedSpy).not.toHaveBeenCalled();

    const db = await getLocalDb();
    const commitments = await db.getAll('aiCommitments');
    expect(commitments.length).toBe(2);
    expect(commitments[0]?.vector).toBeUndefined();

    // Deduplication by exact text still works without vector
    await AICommitmentService.upsertCommitments('doc_1', ['Купить молоко'], '2026-09-23');
    const updated = await db.getAll('aiCommitments');
    expect(updated.length).toBe(2);
  });

  it('9. D-25: findRelatedNotes with docId returns [] without indexing consent', async () => {
    setIndexingConsent(USER, 'unanswered');
    expect(hasIndexingConsent(USER)).toBe(false);

    const related = await findRelatedNotes({ docId: 'doc_1' });
    expect(related).toEqual([]);
    expect(embedSpy).not.toHaveBeenCalled();
  });
});

