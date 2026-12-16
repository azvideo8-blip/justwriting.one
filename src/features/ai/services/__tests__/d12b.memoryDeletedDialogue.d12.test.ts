import { describe, it, expect, vi } from 'vitest';

// d12b (ежедневный аудит 12.12, режим C, правило 4 «Видимость для ИИ»):
// разговор удалён — его реплики не должны уходить поставщику извлечением памяти.
// Настоящие: AIChatMemoryService.extractFromDialogue, topicHidden, hiddenNoteIdsFromDocs,
// isExcludedFromAI, withMessageIds, toApiContent. Мокается только край:
// IndexedDB, AIService (ИИ), синк и текущий пользователь.

const extractMock = vi.fn();
const embedMock = vi.fn();
const putMock = vi.fn(async (..._a: unknown[]) => 'ok');
let headReadFails = false;
let memRows: Row[] = [];

const MARKER = 'MARKER_DAILY_2026_12_12';

type Row = Record<string, unknown>;
let dialogueRow: Row | undefined;
const docs: Row[] = [{ id: 'n1', uuid: 'uuid-n1', title: 'заметка' }];

const liveDialogue = () => ({
  id: 'd1',
  title: 'разговор',
  personaId: 'p1',
  documentId: 'n1',
  documentUuid: 'uuid-n1',
  messages: [
    { id: 'm1', role: 'user', content: 'я опять не могу уснуть из-за тревоги' },
    { id: 'm2', role: 'assistant', content: 'расскажи подробнее' },
    { id: 'm3', role: 'user', content: 'это длится третью неделю подряд' },
  ],
  createdAt: 1,
  updatedAt: 2,
});

// Надгробие S-58: messages: [], ни documentId, ни documentUuid (dialogueMerge.ts:68-81).
const tombstone = () => ({
  id: 'd1',
  title: '',
  personaId: 'p1',
  personaName: 'Персона',
  personaEmoji: '',
  messages: [],
  createdAt: 1,
  updatedAt: 3,
  deletedAt: 3,
  schema: 1,
});

const window = () => [
  { id: 'm1', role: 'user', content: `я опять не могу уснуть из-за тревоги, ${MARKER}` },
  { id: 'm2', role: 'assistant', content: 'расскажи подробнее' },
  { id: 'm3', role: 'user', content: 'это длится третью неделю подряд' },
];

vi.mock('@/core/storage/localDb', async (orig) => ({
  ...(await orig<typeof import('@/core/storage/localDb')>()),
  randomUUID: () => 'mem-1',
  getLocalDb: vi.fn(async () => ({
    getAll: vi.fn(async (store: string) => (store === 'documents' ? docs : store === 'aiChatMemory' ? memRows : [])),
    get: vi.fn(async (store: string) => {
      if (store === 'aiDialogues' && headReadFails) throw new Error('idb read failed');
      return store === 'aiDialogues' ? dialogueRow : undefined;
    }),
    put: putMock,
    transaction: vi.fn(() => ({
      store: { get: vi.fn(async () => dialogueRow), put: vi.fn(async () => 'ok') },
      // Аудит 16.12: запись памяти — putDerived (своя транзакция).
      objectStore: (name: string) => ({
        keyPath: 'id',
        get: async () => undefined,
        put: (row: unknown) => putMock(name, row),
        index: () => ({ get: async () => undefined }),
      }),
      done: Promise.resolve(),
    })),
  })),
}));
vi.mock('@/features/ai/services/AIService', () => ({
  AIService: {
    extractChatMemory: (...a: unknown[]) => extractMock(...a),
    embed: (...a: unknown[]) => embedMock(...a),
  },
}));
vi.mock('@/core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn() },
  cloudBaseOf: (x: unknown) => x,
}));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => undefined }));
vi.mock('@/core/ai/indexingConsent', () => ({ hasIndexingConsent: () => false }));
vi.mock('@/features/ai/utils/aiDegradationReporter', () => ({ reportAIDegradation: vi.fn() }));

import { AIChatMemoryService, dropDeadDialogueMemories } from '@/features/ai/services/AIChatMemoryService';

const sentToModel = () => extractMock.mock.calls.map(c => JSON.stringify(c[0]));

describe('d12b: удалённый разговор — реплики не уходят извлечением памяти', () => {
  it('разговор удалён (надгробие) — модели ничего не уходит', async () => {
    dialogueRow = tombstone();
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [] });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(extractMock, 'реплики удалённого разговора ушли поставщику').not.toHaveBeenCalled();
    expect(sentToModel().some(p => p.includes(MARKER))).toBe(false);
  });

  it('разговора нет на устройстве вовсе — модели ничего не уходит', async () => {
    dialogueRow = undefined;
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [] });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(extractMock, 'реплики разговора, которого нет, ушли поставщику').not.toHaveBeenCalled();
  });

  it('контроль: разговор жив — реплики уходят (тест не слепой)', async () => {
    dialogueRow = liveDialogue();
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [] });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(extractMock, 'контроль: живой разговор должен уходить в извлечение памяти').toHaveBeenCalled();
    expect(sentToModel().some(p => p.includes(MARKER))).toBe(true);
  });

  it('контроль: тема разговора скрыта от ИИ — модели ничего не уходит', async () => {
    dialogueRow = liveDialogue();
    docs[0] = { id: 'n1', uuid: 'uuid-n1', title: 'заметка', excludedFromAI: true };
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [] });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(extractMock, 'контроль: EC-11 должен останавливать скрытую тему').not.toHaveBeenCalled();
    docs[0] = { id: 'n1', uuid: 'uuid-n1', title: 'заметка' };
  });
  it('разговор удалили, пока модель извлекала память, — память не пишется', async () => {
    dialogueRow = liveDialogue();
    putMock.mockClear();
    extractMock.mockReset();
    extractMock.mockImplementation(async () => {
      dialogueRow = tombstone();
      return { ok: true, memories: [{ kind: 'fact', text: `память о ${MARKER}` }] };
    });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(extractMock).toHaveBeenCalledTimes(1);
    expect(putMock.mock.calls.filter(c => c[0] === 'aiChatMemory'), 'память удалённого разговора записана').toEqual([]);
  });

  it('контроль: разговор жив после вызова — память пишется', async () => {
    dialogueRow = liveDialogue();
    putMock.mockClear();
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [{ kind: 'fact', text: 'память' }] });

    await AIChatMemoryService.extractFromDialogue('d1', window());

    expect(putMock.mock.calls.filter(c => c[0] === 'aiChatMemory')).toHaveLength(1);
  });

  it('сбой чтения разговора — «нет ответа», модели ничего не уходит', async () => {
    dialogueRow = liveDialogue();
    headReadFails = true;
    extractMock.mockReset();
    extractMock.mockResolvedValue({ ok: true, memories: [] });

    await AIChatMemoryService.extractFromDialogue('d1', window());
    headReadFails = false;

    expect(extractMock).not.toHaveBeenCalled();
  });

  it('память разговора-надгробия не отдаётся ИИ (окно до надгробия при удалении)', async () => {
    const mem = { id: 'x', kind: 'fact', text: MARKER, sourceDialogueId: 'd1', sourceDocumentIds: [], createdAt: 1, updatedAt: 1 } as never;
    dialogueRow = tombstone();
    expect(await dropDeadDialogueMemories([mem])).toEqual([]);
    dialogueRow = liveDialogue();
    expect(await dropDeadDialogueMemories([mem]), 'контроль: живой разговор').toHaveLength(1);
    dialogueRow = undefined;
    expect(await dropDeadDialogueMemories([mem]), 'головы нет (не доехала) — не ужесточаем').toHaveLength(1);
  });
  it('getPreferences, getRelevant, getUsableConclusions не отдают память разговора-надгробия', async () => {
    const base = { sourceDialogueId: 'd1', sourceDocumentIds: [], createdAt: 1, updatedAt: 1, vector: [1, 0] };
    memRows = [
      { id: 'p', kind: 'preference', text: MARKER, ...base },
      { id: 'f', kind: 'fact', text: MARKER, ...base },
      { id: 'c', kind: 'conclusion', text: MARKER, ...base },
    ];
    dialogueRow = tombstone();
    expect(await AIChatMemoryService.getPreferences()).toEqual([]);
    expect(await AIChatMemoryService.getRelevant([1, 0])).toEqual([]);
    expect(await AIChatMemoryService.getUsableConclusions([])).toEqual([]);
    dialogueRow = liveDialogue();
    expect(await AIChatMemoryService.getPreferences(), 'контроль').toHaveLength(1);
    expect(await AIChatMemoryService.getRelevant([1, 0]), 'контроль: факт и предпочтение').toHaveLength(2);
    expect(await AIChatMemoryService.getUsableConclusions([]), 'контроль').toHaveLength(1);
    memRows = [];
  });
});
