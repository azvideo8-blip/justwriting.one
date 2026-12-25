// Аудит 0.11.61: края putFacetFresh и счёт пересказа.
// Н-3 (Qoder): сборщик соседней вкладки добавил заметку в грань под тем же id — пересказ по
//   снимку снимал «ждёт пересказа». Мутация: сверка «подмножество» вместо «то же множество» — красный.
// E (Claude): уборка граней упала, заметка осталась в строке, но поколение поднято — страж
//   прохода не даёт записать. Мутация: убрать `!run.current(snap.noteIds)` — красный.
// Н-4 (Qoder): незаписанный пересказ — не «готово». Мутация: счёт до записи — красный.
import 'fake-indexeddb/auto';
import { it, expect, vi, beforeEach } from 'vitest';

const UID = 'u-a61-facet';
const h = vi.hoisted(() => ({ summarize: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u-a61-facet' }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() } }));
vi.mock('../AIService', () => ({ AIService: { summarizeFacet: h.summarize } }));
vi.mock('../AIBackgroundBudget', () => ({ AIBackgroundBudget: { canSpend: () => true, spend: () => {} } }));
vi.mock('../../utils/retrieval/docSnapshot', () => ({ loadVisibleNoteKeys: vi.fn(async () => new Set(['n1', 'n2', 'n3'])) }));
vi.mock('../AIEmbeddingService', () => ({
  AIEmbeddingService: { getAll: vi.fn(async () => [{ documentId: 'n1', chunkTexts: ['выдуманный фрагмент один'] }, { documentId: 'n2', chunkTexts: ['выдуманный фрагмент два'] }]) },
}));

const { getLocalDb } = await import('../../../../core/storage/localDb');
const { bumpDerivedGeneration } = await import('../../../../core/ai/derivedGeneration');
const { AIProfileFacetSummarizer } = await import('../AIProfileFacetSummarizer');
const { writeFacetStore } = await import('../../../../core/services/facetLock');
const seed = (row: object) => writeFacetStore(s => s.put(row as never));

const facet = { id: 'f1', label: 'тема', summary: 'старый пересказ', centroid: [], noteIds: ['n1', 'n2'], noteCount: 2, chunkCount: 2, firstAt: 0, lastAt: 0, updatedAt: 1 };

async function neighbourWrite(row: object) {
  const tx = (await getLocalDb()).transaction('aiProfileFacets', 'readwrite');
  await tx.store.put(row as never);
  await tx.done;
}

beforeEach(async () => {
  localStorage.clear();
  h.summarize.mockReset();
  await writeFacetStore(s => s.clear());
});

it('Н-3: сборщик соседней вкладки добавил заметку — пересказ по снимку не снимает «ждёт пересказа»', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, pendingSummary: true });
  h.summarize.mockImplementation(async () => {
    await neighbourWrite({ ...facet, noteIds: ['n1', 'n2', 'n3'], noteCount: 3, summary: '', pendingSummary: true });
    return { ok: true, label: 'тема', summary: 'пересказ без n3' };
  });
  const res = await AIProfileFacetSummarizer.summarizePending();
  const row = await db.get('aiProfileFacets', 'f1');
  expect(row?.noteIds).toEqual(['n1', 'n2', 'n3']);
  expect(row?.pendingSummary).toBe(true);
  expect(row?.summary).toBe('');
  // Н-4: незаписанный пересказ — несвежая грань, не «готово».
  expect(res.done).toBe(0);
  expect(res.failed).toBe(1);
});

it('Н-4: resummarizeDirty — незаписанный пересказ в failed, не в count', async () => {
  await seed({ ...facet, dirty: true });
  h.summarize.mockImplementation(async () => {
    await neighbourWrite({ ...facet, noteIds: ['n1', 'n2', 'n3'], noteCount: 3, summary: '', dirty: true });
    return { ok: true, label: 'тема', summary: 'пересказ без n3' };
  });
  const res = await AIProfileFacetSummarizer.resummarizeDirty();
  expect(res.count).toBe(0);
  expect(res.failed).toBe(1);
});

it('E: заметка осталась в строке (уборка граней упала), поколение поднято — пересказ не пишется', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, dirty: true });
  h.summarize.mockImplementation(async () => {
    bumpDerivedGeneration(UID, 'n1');
    return { ok: true, label: 'тема', summary: 'пересказ со скрытой n1' };
  });
  await AIProfileFacetSummarizer.resummarizeDirty();
  expect((await db.get('aiProfileFacets', 'f1'))?.summary).toBe('старый пересказ');
});

it('контроль: никто не трогал — пересказ записан и посчитан', async () => {
  const db = await getLocalDb();
  await seed({ ...facet, pendingSummary: true });
  h.summarize.mockResolvedValue({ ok: true, label: 'тема', summary: 'свежий пересказ' });
  const res = await AIProfileFacetSummarizer.summarizePending();
  expect((await db.get('aiProfileFacets', 'f1'))?.summary).toBe('свежий пересказ');
  expect(res.done).toBe(1);
  expect(res.failed).toBe(0);
});
