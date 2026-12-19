// Дейлик 03.12 Н-1: повтор упавшего вызова в пересказе граней нёс выдержки,
// собранные до первого запроса, — заметку, скрытую пока он шёл, модель получала
// второй раз. Теперь перед повтором видимость перечитывается.
// Мутация: в AIProfileFacetSummarizer вернуть повтор без retryStillVisible
// (в любом из двух проходов) — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const facets = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const visible = vi.hoisted(() => ({ keys: new Set(['n1']) }));
// Перед повтором видимость сверяется по строкам documents (retryStillVisible).
const docs = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const db = { getAll: vi.fn(async (store: string) => store === 'documents' ? docs.rows : facets.rows) };
vi.mock('../../../../core/storage/localDb', () => ({ getLocalDb: async () => db }));
vi.mock('../../../../core/services/facetLock', () => ({
  writeFacetStore: async <T>(fn: (store: { put: (f: unknown) => Promise<void> }) => Promise<T>) => fn({ put: async () => {} }),
  putFacetFresh: async () => true,
}));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreSync: vi.fn() } }));
vi.mock('../../utils/retrieval/docSnapshot', () => ({ loadVisibleNoteKeys: async () => new Set(visible.keys) }));
vi.mock('../AIEmbeddingService', () => ({ AIEmbeddingService: { getAll: async () => [{ documentId: 'n1', chunkTexts: ['МАРКЕР_синтетика'] }] } }));
vi.mock('../AIBackgroundBudget', () => ({ AIBackgroundBudget: { canSpend: () => true, spend: vi.fn() } }));
const summarizeFacet = vi.hoisted(() => vi.fn());
vi.mock('../AIService', () => ({ AIService: { summarizeFacet } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { AIProfileFacetSummarizer } from '../AIProfileFacetSummarizer';

/** Первый запрос падает, а пока он шёл, человек скрыл заметку n1. */
function hideDuringFirstCall() {
  let n = 0;
  summarizeFacet.mockImplementation(async () => {
    n++;
    if (n === 1) { visible.keys = new Set(); docs.rows = [{ id: 'n1', excludedFromAI: true }]; return { ok: false, error: 'UPSTREAM' }; }
    return { ok: true, summary: 'ok' };
  });
}

describe('Н-1 03.12: повтор пересказа грани не несёт скрытую заметку', () => {
  beforeEach(() => { vi.clearAllMocks(); visible.keys = new Set(['n1']); docs.rows = [{ id: 'n1' }]; vi.useFakeTimers({ shouldAdvanceTime: true }); });

  it('несвежая грань: заметку скрыли во время первого запроса — повтора нет', async () => {
    facets.rows = [{ id: 'f1', label: 'тема', summary: 'старое', noteIds: ['n1'], dirty: true }];
    hideDuringFirstCall();
    await expect(AIProfileFacetSummarizer.resummarizeDirty()).resolves.toEqual({ count: 0, failed: 1 });
    expect(summarizeFacet).toHaveBeenCalledTimes(1);
  });

  it('новая грань с затравкой: то же', async () => {
    facets.rows = [{ id: 'f2', label: 'тема', summary: '', noteIds: ['n1'], pendingSummary: true, _excerptSeed: ['МАРКЕР_синтетика'] }];
    hideDuringFirstCall();
    await expect(AIProfileFacetSummarizer.summarizePending()).resolves.toEqual({ done: 0, failed: 1 });
    expect(summarizeFacet).toHaveBeenCalledTimes(1);
  });

  it('КОНТРОЛЬ: заметка видима — повтор идёт', async () => {
    facets.rows = [{ id: 'f3', label: 'тема', summary: 'старое', noteIds: ['n1'], dirty: true }];
    summarizeFacet.mockResolvedValueOnce({ ok: false, error: 'UPSTREAM' }).mockResolvedValueOnce({ ok: true, summary: 'ok' });
    await expect(AIProfileFacetSummarizer.resummarizeDirty()).resolves.toEqual({ count: 1, failed: 0 });
    expect(summarizeFacet).toHaveBeenCalledTimes(2);
  });
});
