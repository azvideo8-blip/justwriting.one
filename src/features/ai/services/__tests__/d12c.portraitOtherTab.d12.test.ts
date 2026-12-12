import { describe, it, expect, vi } from 'vitest';

// d12c (ежедневный аудит 12.12, режим C, правило 4 «Видимость для ИИ»):
// «Обновить профиль» идёт минуты и шлёт разделы по одному. Заметку скрыли от ИИ
// в СОСЕДНЕЙ вкладке — эпоха портрета (portraitEpoch.ts:7, счётчик одной вкладки)
// не поднимается, и следующий раздел уходит со сводкой скрытой заметки.
// Настоящие: AIProfileService.generate, isExcludedFromAI, loadVisibleNoteKeys,
// analyzeWritingStyle. Мокается только край: IndexedDB, AIService, фасеты,
// LocalVersionService, бюджет, облако и текущий пользователь.

const chatMock = vi.fn();
let facetsRows: Row[] = [];
let memoryRows: Row[] = [];
const MARKER = 'MARKER_DAILY_2026_12_12';

type Row = Record<string, unknown>;
const state: Record<string, Row[]> = {};

function seed() {
  state.documents = ['n1', 'n2', 'n3'].map(id => ({ id, uuid: `uuid-${id}`, title: `заметка ${id}` }));
  state.aiSummaries = ['n1', 'n2', 'n3'].map(id => ({
    documentId: id,
    summary: id === 'n1' ? `сводка n1: ${MARKER}` : `сводка ${id}`,
    tone: 'спокойный',
    themes: [`тема-${id}`],
    insights: [],
    processedAt: 1,
  }));
  state.aiChatMemory = [];
  state.aiDialogues = [];
  facetsRows = [];
  memoryRows = [];
}

/** Соседняя вкладка скрыла заметку от ИИ: строка в общей базе уже новая,
 *  событие note.excludedFromAI в этой вкладке не раздаётся (domainEvents.ts:59 —
 *  межвкладочно уходит только sync.notesPulled). */
function hideInOtherTab(id: string) {
  state.documents = (state.documents ?? []).map(d => (d.id === id ? { ...d, excludedFromAI: true } : d));
}

vi.mock('@/core/storage/localDb', () => ({
  getLocalDb: vi.fn(async () => ({
    getAll: vi.fn(async (store: string) => state[store] ?? []),
    getAllKeys: vi.fn(async (store: string) => (state[store] ?? []).map(r => r.documentId as string)),
    get: vi.fn(async (store: string, key: string) => (state[store] ?? []).find(r => r.id === key)),
    put: vi.fn(async () => 'ok'),
  })),
}));
vi.mock('@/features/ai/services/AIService', () => ({
  AIService: { chat: (...a: unknown[]) => chatMock(...a) },
}));
vi.mock('@/features/ai/services/AIProfileFacetService', () => ({
  AIProfileFacetService: { getAll: vi.fn(async () => facetsRows) },
}));
vi.mock('@/features/ai/services/AIChatMemoryService', () => ({
  usableMemories: () => memoryRows,
  dropDeadDialogueMemories: async (m: unknown[]) => m,
}));
vi.mock('@/core/services/LocalVersionService', () => ({
  LocalVersionService: { getLatestContent: vi.fn(async () => 'текст заметки для метрик стиля') },
}));
vi.mock('@/features/ai/services/AIBackgroundBudget', () => ({
  AIBackgroundBudget: { canSpend: () => true, spend: vi.fn() },
}));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => undefined }));
vi.mock('@/core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => false }));
vi.mock('@/core/data', () => ({ DataProvider: { get: vi.fn(async () => null), set: vi.fn(async () => undefined) } }));
vi.mock('@/core/services/CloudSyncService', () => ({ CloudSyncService: { syncPortrait: vi.fn(async () => undefined) } }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: vi.fn(async (v: unknown) => v),
  maybeDecrypt: vi.fn(async (v: unknown) => v),
}));
vi.mock('@/core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn() },
}));

import { AIProfileService } from '@/features/ai/services/AIProfileService';

const payloads = () => chatMock.mock.calls.map(c => JSON.stringify(c[0]));

describe('d12c: заметку скрыли в соседней вкладке посреди «Обновить профиль»', () => {
  it('разделы после скрытия не несут сводку скрытой заметки', async () => {
    localStorage.clear();
    seed();
    chatMock.mockReset();
    let calls = 0;
    chatMock.mockImplementation(async () => {
      calls++;
      if (calls === 1) hideInOtherTab('n1');
      return { ok: true, text: 'три предложения раздела без заголовков.' };
    });

    const res = await AIProfileService.generate();

    // Проход сдаётся до следующего раздела и не пишет портрет (правка 12.12).
    expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
    const after = payloads().slice(1);
    expect(
      after.some(p => p.includes(MARKER)),
      'сводка скрытой заметки ушла поставщику в разделе после скрытия',
    ).toBe(false);
  });

  it('контроль: заметку не скрывали — сводка в разделах есть (тест не слепой)', async () => {
    localStorage.clear();
    seed();
    chatMock.mockReset();
    chatMock.mockImplementation(async () => ({ ok: true, text: 'три предложения раздела без заголовков.' }));

    await AIProfileService.generate();

    expect(payloads().slice(1).some(p => p.includes(MARKER)), 'контроль: живая сводка должна попадать в разделы').toBe(true);
  });
  const passWith = async (midPass: () => void, atCall = 1) => {
    chatMock.mockReset();
    let calls = 0;
    chatMock.mockImplementation(async () => {
      calls++;
      if (calls === atCall) midPass();
      return { ok: true, text: 'три предложения раздела без заголовков.' };
    });
    const res = await AIProfileService.generate();
    return { res, calls: chatMock.mock.calls.length };
  };

  it('грань из разговора: разговор удалён в соседней вкладке — проход сдаётся', async () => {
    localStorage.clear();
    seed();
    state.aiDialogues = [{ id: 'd1', messages: [], createdAt: 1, updatedAt: 1 }];
    facetsRows = ['a', 'b', 'c'].map(k => ({ id: k, label: k, summary: `грань ${k}`, noteCount: 1, noteIds: ['n2'], dialogueIds: k === 'a' ? ['d1'] : [] }));

    const { res, calls } = await passWith(() => {
      state.aiDialogues = [{ id: 'd1', messages: [], createdAt: 1, updatedAt: 2, deletedAt: 2 }];
    });

    expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
    expect(calls).toBe(1);
  });

  it('предпочтение из памяти: её заметку скрыли в соседней вкладке — проход сдаётся', async () => {
    localStorage.clear();
    seed();
    state.documents = [...(state.documents ?? []), { id: 'n9', uuid: 'uuid-n9', title: 'не разобрана' }];
    memoryRows = [{ id: 'm', kind: 'preference', text: 'коротко', sourceDocumentIds: ['uuid-n9'] }];

    const { res, calls } = await passWith(() => hideInOtherTab('n9'));

    expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
    expect(calls).toBe(1);
  });
  it('скрыли во время последнего раздела — портрет не записывается', async () => {
    localStorage.clear();
    seed();

    const { res, calls } = await passWith(() => hideInOtherTab('n1'), 5);

    expect(calls).toBe(5);
    expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
  });
});
