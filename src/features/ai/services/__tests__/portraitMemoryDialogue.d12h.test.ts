// Аудит 12.12-2 (Н-4, тест аудитора): разговор-источник предпочтения памяти удалили
// посреди «Обновить профиль» (соседняя вкладка, другое устройство) — раздел «Стиль
// общения» не уходит поставщику, портрет не записывается. Мутация: убрать
// memoryDialogueIds из источников AIProfileService → красный.
import { describe, it, expect, vi } from 'vitest';

const chatMock = vi.fn();
let facetsRows: Row[] = [];
let memoryRows: Row[] = [];
const PREF = 'PREF_MARKER_D12_H';

type Row = Record<string, unknown>;
const state: Record<string, Row[]> = {};

function seed() {
  state.documents = ['n1', 'n2', 'n3'].map(id => ({ id, uuid: `uuid-${id}`, title: `заметка ${id}` }));
  state.aiSummaries = ['n1', 'n2', 'n3'].map(id => ({
    documentId: id,
    summary: `сводка ${id}`,
    tone: 'спокойный',
    themes: [`тема-${id}`],
    insights: [],
    processedAt: 1,
  }));
  state.aiChatMemory = [];
  state.aiDialogues = [{ id: 'd9', messages: [], createdAt: 1, updatedAt: 1 }];
  facetsRows = ['a', 'b', 'c'].map(k => ({ id: k, label: k, summary: `грань ${k}`, noteCount: 1, noteIds: ['n2'], dialogueIds: [] }));
  // Предпочтение из памяти разговора d9: в гранях разговора нет — только память.
  memoryRows = [{ id: 'm1', kind: 'preference', text: PREF, sourceDocumentIds: ['uuid-n2'], sourceDialogueId: 'd9' }];
}

// Ревью 0.11.54: крючок внутри проверки источников — стирание посреди неё.
let onSourcesCheck: (() => void) | null = null;
vi.mock('@/features/ai/utils/sourcesStillVisible', async (orig) => {
  const real = await orig<typeof import('@/features/ai/utils/sourcesStillVisible')>();
  return {
    ...real,
    sourcesStillVisible: async (s: Parameters<typeof real.sourcesStillVisible>[0]) => {
      const r = await real.sourcesStillVisible(s);
      onSourcesCheck?.();
      return r;
    },
  };
});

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
// Начало прохода: разговор жив, память берётся (настоящий dropDeadDialogueMemories
// на живом разговоре тоже её берёт — здесь он не нужен, как и в d12c).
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
import { invalidatePortrait } from '@/core/ai/portraitEpoch';

const payloads = () => chatMock.mock.calls.map(c => JSON.stringify(c[0]));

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

describe('d12h: разговор-источник предпочтения удалён посреди «Обновить профиль»', () => {
  it('раздел «Стиль общения» не несёт предпочтение удалённого разговора, проход сдаётся', async () => {
    localStorage.clear();
    seed();

    const { res } = await passWith(() => {
      state.aiDialogues = [{ id: 'd9', messages: [], createdAt: 1, updatedAt: 2, deletedAt: 2 }];
    });

    expect(
      payloads().some(p => p.includes(PREF)),
      'текст предпочтения удалённого разговора ушёл поставщику',
    ).toBe(false);
    expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
  });

  // Ревью 0.11.54. Мутация: в stillValid сверять эпоху до await sourcesStillVisible → красный.
  it('«Удалить все данные ИИ» во время последней проверки источников — портрет и кэш разделов не пишутся', async () => {
    localStorage.clear();
    seed();
    let calls = 0;
    chatMock.mockReset();
    chatMock.mockImplementation(async () => { calls++; return { ok: true, text: 'три предложения раздела без заголовков.' }; });
    onSourcesCheck = () => { if (calls >= 5) invalidatePortrait(); };
    try {
      const res = await AIProfileService.generate();
      expect(res).toEqual({ ok: false, error: 'invalidated_during_generation' });
      expect(Object.keys(localStorage).filter(k => k.startsWith('ai_portrait_sections') || k.startsWith('ai_user_portrait'))).toEqual([]);
    } finally {
      onSourcesCheck = null;
    }
  });

  it('контроль: разговор не удалён — предпочтение в разделе есть (тест не слепой)', async () => {
    localStorage.clear();
    seed();

    const { res } = await passWith(() => {});

    expect(payloads().some(p => p.includes(PREF)), 'контроль: живое предпочтение должно попадать в раздел').toBe(true);
    expect(res.ok).toBe(true);
  });
});
