// Аудит 0.11.60 (Н-2, Qoder DeepSeek-Flash): пересказ граней писал грань из снимка начала
// прохода после вызова модели. Замок граней — только этой вкладки: уборка в соседней
// (скрытие заметки) проходила, пока ждали модель, и снимок возвращал грань со скрытой
// заметкой и её пересказом. Теперь — putFacetFresh: свежая строка + страж прохода.
// Мутация: снова `facetStore.put(f)` из снимка — оба теста красные.
import 'fake-indexeddb/auto';
import { it, expect, vi, beforeEach } from 'vitest';

const UID = 'u-a60-facet';
const h = vi.hoisted(() => ({ summarize: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u-a60-facet' }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() } }));
vi.mock('../AIService', () => ({ AIService: { summarizeFacet: h.summarize } }));
vi.mock('../AIBackgroundBudget', () => ({ AIBackgroundBudget: { canSpend: () => true, spend: () => {} } }));
vi.mock('../../utils/retrieval/docSnapshot', () => ({ loadVisibleNoteKeys: vi.fn(async () => new Set(['n1', 'n2'])) }));
vi.mock('../AIEmbeddingService', () => ({
  AIEmbeddingService: { getAll: vi.fn(async () => [{ documentId: 'n1', chunkTexts: ['выдуманный фрагмент один'] }, { documentId: 'n2', chunkTexts: ['выдуманный фрагмент два'] }]) },
}));

const { getLocalDb } = await import('../../../../core/storage/localDb');
const { bumpDerivedGeneration } = await import('../../../../core/ai/derivedGeneration');
const { AIProfileFacetSummarizer } = await import('../AIProfileFacetSummarizer');
const { writeFacetStore } = await import('../../../../core/services/facetLock');
const seed = (row: object) => writeFacetStore(s => s.put(row as never));

const facet = { id: 'f1', label: 'тема', summary: 'старый пересказ', centroid: [], noteIds: ['n1', 'n2'], noteCount: 2, chunkCount: 2, firstAt: 0, lastAt: 0, updatedAt: 1 };

// Соседняя вкладка во время вызова модели: уборка n1 — поколение в localStorage и
// строка без n1, пересказ стёрт (как purgeNoteDerivatives).
async function neighbourPurge() {
  bumpDerivedGeneration(UID, 'n1');
  // Замок граней — этой вкладки; соседняя пишет мимо него, своей транзакцией.
  const tx = (await getLocalDb()).transaction('aiProfileFacets', 'readwrite');
  await tx.store.put({ ...facet, noteIds: ['n2'], noteCount: 1, summary: '', dirty: true, pendingSummary: true } as never);
  await tx.done;
}

beforeEach(async () => {
  localStorage.clear();
  h.summarize.mockReset();
  await writeFacetStore(s => s.clear());
});

it('resummarizeDirty: уборка в соседней вкладке во время вызова модели — снимок не возвращает заметку', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, dirty: true });
  h.summarize.mockImplementation(async () => { await neighbourPurge(); return { ok: true, label: 'тема', summary: 'НОВЫЙ пересказ со скрытой' }; });
  await AIProfileFacetSummarizer.resummarizeDirty();
  const row = await db.get('aiProfileFacets', 'f1');
  expect(row?.noteIds).toEqual(['n2']);
  expect(row?.summary).toBe('');
});

it('summarizePending: то же', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, pendingSummary: true });
  h.summarize.mockImplementation(async () => { await neighbourPurge(); return { ok: true, label: 'тема', summary: 'НОВЫЙ пересказ со скрытой' }; });
  await AIProfileFacetSummarizer.summarizePending();
  const row = await db.get('aiProfileFacets', 'f1');
  expect(row?.noteIds).toEqual(['n2']);
  expect(row?.summary).toBe('');
});

it('КОНТРОЛЬ: уборки не было — новый пересказ записан', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, dirty: true });
  h.summarize.mockResolvedValue({ ok: true, label: 'тема', summary: 'новый пересказ' });
  await AIProfileFacetSummarizer.resummarizeDirty();
  expect((await db.get('aiProfileFacets', 'f1'))?.summary).toBe('новый пересказ');
});
