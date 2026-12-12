import { describe, it, expect, vi } from 'vitest';

// d12a (ежедневный аудит 12.12, режим C, правило 4 «Видимость для ИИ»):
// «Обновить профиль» / «Проверить грани» идут минуты. Разговор удалили посреди
// прохода — следующая пачка не должна нести его пересказ (`aiDialogueEvents`).
// Настоящие: AIFacetJudgeService, AIProfileFacetService.getAll (предпроходный
// фильтр), dialogueFacetVisibility, hiddenNoteIdsFromDocs, isExcludedFromAI,
// loadVisibleNoteKeys. Мокается только край: AIService (ИИ) и IndexedDB.

const judgeMock = vi.fn();
const summarizeMock = vi.fn();

type Row = Record<string, unknown>;
const state: Record<string, Row[]> = {};

const MARKER = 'MARKER_DAILY_2026_12_12';

function seed() {
  state.documents = ['n1', 'n2', 'n3', 'n4'].map(id => ({ id, uuid: `uuid-${id}`, title: `заметка ${id}` }));
  state.aiSummaries = ['n1', 'n2', 'n3', 'n4'].map(id => ({ documentId: id, themes: [`тема-${id}`], insights: [] }));
  state.aiDialogues = ['d1', 'd2', 'd3', 'd4'].map(id => ({
    id,
    documentId: `n${id.slice(1)}`,
    documentUuid: `uuid-n${id.slice(1)}`,
    messages: [{ type: 'user', content: `реплика разговора ${id}` }],
  }));
  state.aiDialogueEvents = ['d1', 'd2', 'd3', 'd4'].map(id => ({
    dialogueId: id,
    summary: id === 'd4' ? `пересказ разговора d4: ${MARKER}` : `пересказ разговора ${id}`,
  }));
  state.aiProfileFacets = ['f1', 'f2', 'f3', 'f4'].map(id => ({
    id,
    label: `грань ${id}`,
    // длинная сводка — чтобы пачки нарезались по CHUNK_MAX = 3
    summary: `сводка грани ${id} `.repeat(60),
    noteIds: [`n${id.slice(1)}`],
    dialogueIds: [`d${id.slice(1)}`],
    noteCount: 1,
  }));
}

/** removeDialogueTraces + AIDialogueService.delete: событие стёрто, разговор убран из грани. */
function deleteDialogue(id: string) {
  state.aiDialogueEvents = (state.aiDialogueEvents ?? []).filter(e => e.dialogueId !== id);
  state.aiDialogues = (state.aiDialogues ?? []).filter(d => d.id !== id);
  state.aiProfileFacets = (state.aiProfileFacets ?? []).map(f => ({
    ...f,
    dialogueIds: ((f.dialogueIds as string[]) ?? []).filter(d => d !== id),
  }));
}

vi.mock('@/features/ai/services/AIService', () => ({
  AIService: {
    judgeFacets: (...a: unknown[]) => judgeMock(...a),
    summarizeFacet: (...a: unknown[]) => summarizeMock(...a),
  },
}));
vi.mock('@/core/services/facetLock', () => ({
  writeFacetStore: <T,>(fn: (s: unknown, db: unknown) => Promise<T>) => fn({ put: vi.fn(async () => 'ok') }, {}),
  withFacetLock: <T,>(fn: () => Promise<T>) => fn(),
}));
vi.mock('@/core/storage/localDb', () => ({
  getLocalDb: vi.fn(async () => ({
    getAll: vi.fn(async (store: string) => state[store] ?? []),
    getAllKeys: vi.fn(async (store: string) => (state[store] ?? []).map(r => (r.id ?? r.documentId ?? r.dialogueId) as string)),
    get: vi.fn(async (store: string, key: string) =>
      (state[store] ?? []).find(r => (r.id ?? r.documentId ?? r.dialogueId) === key)),
  })),
}));
vi.mock('@/features/ai/services/AIEmbeddingService', () => ({
  AIEmbeddingService: { getAll: vi.fn(async () => []) },
}));

import { AIFacetJudgeService } from '@/features/ai/services/AIFacetJudgeService';

const sentPayloads = () => judgeMock.mock.calls.map(c => JSON.stringify(c[0]));

describe('d12a: разговор удалён посреди проверки граней — его пересказ не уходит модели', () => {
  it('удалён во время первой пачки — вторая пачка не несёт пересказа d4', async () => {
    seed();
    judgeMock.mockReset();
    let calls = 0;
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) => {
      calls++;
      if (calls === 1) deleteDialogue('d4'); // человек удалил разговор, пока шла первая пачка
      return { ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) };
    });

    await AIFacetJudgeService.review();

    const sent = sentPayloads();
    // Грань удалённого разговора не уходит вовсе (правило getAll), поэтому вторая
    // пачка (только f4) не отправляется. Сценарий не слепой: первая пачка ушла.
    expect(sent.length, 'первая пачка ушла').toBeGreaterThan(0);
    expect(
      sent.some(p => p.includes(MARKER)),
      'пересказ удалённого разговора ушёл поставщику',
    ).toBe(false);
  });

  it('надгробие с другого устройства посреди прохода (событие осталось) — пересказ не уходит', async () => {
    seed();
    judgeMock.mockReset();
    let calls = 0;
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) => {
      calls++;
      // Путь мимо AIDialogueService.delete (LocalStoreSyncService, S-58): голова —
      // надгробие без темы, событие и ссылка грани на месте.
      if (calls === 1) {
        state.aiDialogues = (state.aiDialogues ?? []).map(d => (d.id === 'd4' ? { id: 'd4', deletedAt: 1, messages: [] } : d));
      }
      return { ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) };
    });

    await AIFacetJudgeService.review();

    expect(sentPayloads().length).toBeGreaterThan(0);
    expect(sentPayloads().some(p => p.includes(MARKER)), 'пересказ разговора-надгробия ушёл поставщику').toBe(false);
  });

  it('голова пропала посреди прохода, пересказ остался — не уходит', async () => {
    seed();
    judgeMock.mockReset();
    let calls = 0;
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) => {
      calls++;
      if (calls === 1) state.aiDialogues = (state.aiDialogues ?? []).filter(d => d.id !== 'd4');
      return { ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) };
    });

    await AIFacetJudgeService.review();

    expect(sentPayloads().length).toBeGreaterThan(0);
    expect(sentPayloads().some(p => p.includes(MARKER)), 'пересказ разговора, которого нет, ушёл поставщику').toBe(false);
  });

  it('контроль: разговор удалён до прохода — грань не уходит вовсе', async () => {
    seed();
    deleteDialogue('d4');
    judgeMock.mockReset();
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) =>
      ({ ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) }));

    await AIFacetJudgeService.review();

    expect(sentPayloads().some(p => p.includes(MARKER)), 'контроль: до прохода грань должна быть отфильтрована').toBe(false);
  });

  it('контроль: разговор жив — его пересказ в пачке есть (тест не слепой)', async () => {
    seed();
    judgeMock.mockReset();
    judgeMock.mockImplementation(async ({ facets }: { facets: Array<{ facetId: string }> }) =>
      ({ ok: true, verdicts: facets.map(f => ({ facetId: f.facetId, ok: true })) }));

    await AIFacetJudgeService.review();

    expect(sentPayloads().some(p => p.includes(MARKER)), 'контроль: живой разговор должен попадать в пачку').toBe(true);
  });
});
