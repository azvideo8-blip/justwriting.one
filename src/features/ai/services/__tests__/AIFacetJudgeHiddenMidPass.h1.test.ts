import { describe, it, expect, vi } from 'vitest';

// Аудит безопасности 02.12 (H-1): «Обновить профиль» идёт минуты; заметку скрыли
// посреди прохода — следующие пачки проверки граней не несут её тем и текста грани,
// которой она касается. Мутации: убрать перечитку видимости перед пачкой или
// фильтр «грань тронута скрытием» → тест красный.
const judgeMock = vi.fn();
const summarizeMock = vi.fn();
const visibleMock = vi.fn();
const docsState = { n2Hidden: false };
vi.mock('../AIService', () => ({
  AIService: {
    judgeFacets: (...a: unknown[]) => judgeMock(...a),
    summarizeFacet: (...a: unknown[]) => summarizeMock(...a),
  },
}));
vi.mock('../AIProfileFacetService', () => ({
  AIProfileFacetService: {
    getAll: vi.fn(async () => [
      { id: 'f1', label: 'Работа', summary: 'про проект'.repeat(400), noteIds: ['n1'] },
      { id: 'f2', label: 'Семья', summary: 'про семейное событие', noteIds: ['n2'] },
    ]),
  },
}));
vi.mock('../../../../core/services/facetLock', () => ({ writeFacetStore: <T,>(fn: (s: unknown) => Promise<T>) => fn({ put: vi.fn() }) }));
vi.mock('../../../../core/storage/localDb', () => ({
  getLocalDb: vi.fn(async () => ({
    getAll: vi.fn(async (store: string) => (store === 'aiSummaries'
      ? [{ documentId: 'n1', themes: ['проект'], insights: [] }, { documentId: 'n2', themes: ['семейное-событие'], insights: [] }]
      : store === 'documents' ? [{ id: 'n1' }, { id: 'n2', excludedFromAI: docsState.n2Hidden }] : [])),
  })),
}));
vi.mock('../AIEmbeddingService', () => ({ AIEmbeddingService: { getAll: vi.fn(async () => []) } }));
vi.mock('../../utils/retrieval/docSnapshot', () => ({ loadVisibleNoteKeys: (...a: unknown[]) => visibleMock(...a) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { AIFacetJudgeService } from '../AIFacetJudgeService';

describe('H-1: проверка граней перечитывает видимость перед каждой пачкой', () => {
  it('заметку скрыли после первой пачки — вторая не уходит с её гранью', async () => {
    visibleMock.mockReset();
    docsState.n2Hidden = false;
    visibleMock.mockImplementation(async () => new Set(docsState.n2Hidden ? ['n1'] : ['n1', 'n2']));
    judgeMock.mockReset();
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) => {
      docsState.n2Hidden = true; // человек скрыл заметку n2, пока шла первая пачка
      return { ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) };
    });
    await AIFacetJudgeService.review();
    const sent = judgeMock.mock.calls.map(c => JSON.stringify(c[0]));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.some(p => p.includes('семейное'))).toBe(false);
  });

  it('заметка скрыта ещё до прохода — её грань не уходит вовсе (ревью)', async () => {
    visibleMock.mockReset();
    docsState.n2Hidden = true;
    visibleMock.mockResolvedValue(new Set(['n1']));
    judgeMock.mockReset();
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) =>
      ({ ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) }));
    await AIFacetJudgeService.review();
    const sent = judgeMock.mock.calls.map(c => JSON.stringify(c[0]));
    expect(sent.some(p => p.includes('семейн'))).toBe(false);
  });

  it('сбой чтения видимости — проход останавливается, модели ничего не уходит', async () => {
    visibleMock.mockReset();
    docsState.n2Hidden = false;
    visibleMock.mockResolvedValueOnce(new Set(['n1', 'n2'])).mockRejectedValue(new Error('idb'));
    judgeMock.mockReset();
    await AIFacetJudgeService.review();
    expect(judgeMock).not.toHaveBeenCalled();
  });
});
