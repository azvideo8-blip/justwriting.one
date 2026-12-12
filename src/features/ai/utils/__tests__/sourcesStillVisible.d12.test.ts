import { describe, it, expect, vi, beforeEach } from 'vitest';

// Аудит 12.12 (правило 4): перечитка источников перед отправкой модели — общая база,
// не счётчик вкладки. «Нет ответа» (сбой чтения) — не «видно».

type Row = Record<string, unknown>;
const state: Record<string, Row[]> = {};
let fail = false;

vi.mock('../../../../core/storage/localDb', () => ({
  getLocalDb: vi.fn(async () => {
    if (fail) throw new Error('idb');
    return {
      getAll: vi.fn(async (store: string) => state[store] ?? []),
      get: vi.fn(async (store: string, key: string) => (state[store] ?? []).find(r => r.id === key)),
    };
  }),
}));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { sourcesStillVisible } from '../sourcesStillVisible';

beforeEach(() => {
  fail = false;
  state.documents = [{ id: 'n1', uuid: 'u1' }, { id: 'n2', uuid: 'u2', excludedFromAI: true }];
  state.aiDialogues = [
    { id: 'live', messages: [{ role: 'user', content: 'привет' }] },
    { id: 'dead', messages: [], deletedAt: 5 },
    { id: 'leak', messages: [{ role: 'assistant', content: 'см. [#n2]' }] },
    { id: 'pasted', documentId: 'pasted-1700000000000', messages: [{ role: 'assistant', content: 'см. [#pasted-1700000000000]' }] },
  ];
});

describe('sourcesStillVisible', () => {
  it('видимые заметка (по номеру и uuid) и живой разговор — да', async () => {
    expect(await sourcesStillVisible({ noteIds: ['n1', 'u1'], dialogueIds: ['live'] })).toBe(true);
  });
  it('скрытая или отсутствующая заметка — нет', async () => {
    expect(await sourcesStillVisible({ noteIds: ['n2'] })).toBe(false);
    expect(await sourcesStillVisible({ noteIds: ['gone'] })).toBe(false);
  });
  it('разговор-надгробие, пропавший или со ссылкой на скрытую — нет', async () => {
    expect(await sourcesStillVisible({ noteIds: [], dialogueIds: ['dead'] })).toBe(false);
    expect(await sourcesStillVisible({ noteIds: [], dialogueIds: ['gone'] })).toBe(false);
    expect(await sourcesStillVisible({ noteIds: [], dialogueIds: ['leak'] })).toBe(false);
  });
  it('сбой чтения — нет', async () => {
    fail = true;
    expect(await sourcesStillVisible({ noteIds: ['n1'] })).toBe(false);
  });
  it('разговор о вставленном тексте (S-63, строки в documents нет) — да', async () => {
    expect(await sourcesStillVisible({ noteIds: [], dialogueIds: ['pasted'] })).toBe(true);
  });
  // Аудит 12.12-2, Н-4: разговор-источник предпочтения. Мутация: убрать цикл по
  // memoryDialogueIds → первый красный; проверять его через dialogueFacetVisible → второй.
  it('разговор памяти: надгробие — нет; головы нет (не доехал, ручная память) — да', async () => {
    expect(await sourcesStillVisible({ noteIds: [], memoryDialogueIds: ['dead'] })).toBe(false);
    expect(await sourcesStillVisible({ noteIds: [], memoryDialogueIds: ['manual', 'gone', 'live'] })).toBe(true);
  });
});
