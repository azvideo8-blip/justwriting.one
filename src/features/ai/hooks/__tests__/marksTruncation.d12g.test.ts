// Аудит 12.12-2 (Н-3, тест аудитора): обрезка контекста > 49 000 режет тело с начала.
// Метка хода и метки типа либо все на месте, либо нет ни одной — иначе клиент
// включал рассуждение по метке счёта, а сервер без метки хода не ставил правило.
// Мутация: убрать возврат потерянных меток (lostMarks) в useAIChat → красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { useAIChat } from '@/features/ai/hooks/useAIChat';
import { getLocalDb } from '@/core/storage/localDb';
import * as transport from '@/features/ai/utils/aiChatTransport';
import { useAiLimitStore } from '@/features/ai/store/useAiLimitStore';
import { ARCHIVE_COUNT_MARK, ARCHIVE_TURN_MARK } from '@/shared/ai/archiveAnswerRule';

let rawContext = '';
vi.mock('@/core/sync/syncFlags', async (orig) => ({
  ...(await orig<typeof import('@/core/sync/syncFlags')>()),
  answerCountReasoningEnabled: vi.fn(async () => true),
}));
vi.mock('@/core/auth', async (orig) => ({
  ...(await orig<typeof import('@/core/auth')>()),
  getCurrentUser: () => ({ uid: 'u1', displayName: null }),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/shared/i18n', () => ({
  useLanguage: () => ({ language: 'ru', t: (k: string) => k }),
}));
vi.mock('@/features/ai/services/aiChatContext', () => ({
  useAIChatContext: () => ({
    buildContext: vi.fn(async () => ({
      userPortrait: null,
      customPersona: undefined,
      searchContext: rawContext,
      memoryContext: null,
      injectedDocumentIds: [],
      allowedFirstSeenDates: [],
      degradedReason: null,
    })),
    getAttachedNote: vi.fn().mockReturnValue(null),
    setAttachedNote: vi.fn(),
    getMessageCount: vi.fn().mockReturnValue(1),
    incrementMessageCount: vi.fn(),
    resetSession: vi.fn(),
  }),
}));

const MARKS = `${ARCHIVE_TURN_MARK}\n${ARCHIVE_COUNT_MARK}\n\n`;
const FILLER = '[Возможно релевантные заметки]\n[#a1 · 2026-11-03]\n' + 'сходила в бассейн и записала это. '.repeat(40) + '\n';

async function probe(pad: number): Promise<{ turn: boolean; count: boolean; reasoning: boolean | undefined }> {
  const base = MARKS + FILLER;
  rawContext = base + 'я'.repeat(Math.max(0, 49_000 - base.length) + pad);
  useAiLimitStore.setState({
    remaining: 10, limit: 10, reasoningRemaining: 10, reasoningLimit: 5, reasoningUsed: 0,
    resetsAt: new Date(Date.now() + 100_000), loaded: true, isAdmin: false,
  } as never);
  let doc = '';
  let reasoning: boolean | undefined;
  vi.spyOn(transport, 'streamChat').mockImplementation(async (params) => {
    doc = params.documentContent ?? '';
    reasoning = params.reasoning;
    const full = 'Один раз [#a1].';
    params.onChunk(full, null);
    return full;
  });
  const { result } = renderHook(() => useAIChat(null, 'cbt', undefined, false));
  await act(async () => { await result.current.sendMessage('Сколько раз я ходила в бассейн в ноябре?'); });
  return { turn: doc.includes(ARCHIVE_TURN_MARK), count: doc.includes(ARCHIVE_COUNT_MARK), reasoning };
}

describe('обрезка контекста > 49 000 и метки хода', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    transport._resetStreamUnavailable();
    const db = await getLocalDb();
    for (const rec of await db.getAll('aiDialogues')) await db.delete('aiDialogues', (rec as { id: string }).id);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true, writable: true });
  });

  it('метка хода и метка типа не разъезжаются после обрезки', async () => {
    const split: number[] = [];
    const autoWithoutRule: number[] = [];
    for (let pad = 1; pad <= 160; pad++) {
      const r = await probe(pad);
      if (r.turn !== r.count) split.push(pad);
      if (!r.turn && r.count && r.reasoning === true) autoWithoutRule.push(pad);
    }
    expect({ split, autoWithoutRule }).toEqual({ split: [], autoWithoutRule: [] });
  }, 60_000);
});
