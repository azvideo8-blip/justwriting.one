import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { useAIChat } from '../useAIChat';
import { getLocalDb, type AIDialogue } from '../../../../core/storage/localDb';
import { LocalVersionService } from '../../../../core/services/LocalVersionService';
import * as transport from '../../utils/aiChatTransport';
import { useAiLimitStore } from '../../store/useAiLimitStore';

/**
 * К32-2 (случай #32, журнал хода 01.12: quote_unquoted 2): в широком ходе запись пришла
 * в выдаче другим отрывком, а модель процитировала её слова из полного текста (видела
 * их в прошлом ходе). Страж сверял только с выдачей и снимал кавычки с настоящих слов
 * человека. Теперь — ещё с полным текстом записей хода. Синтетика.
 * Мутация: не добавлять citedFullTexts в материалы → красный первый тест.
 */

vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ language: 'ru', t: (k: string) => k }) }));
const NOTE = 'local_k32_oct';
const EXCERPT = 'Осенью много работы, вечерами тихо.';
const REAL_QUOTE = 'мне проще очаровать того, кто не останется';
vi.mock('../../services/aiChatContext', () => ({
  useAIChatContext: () => ({
    buildContext: vi.fn().mockResolvedValue({
      userPortrait: null, customPersona: undefined,
      searchContext: `Результаты поиска по архиву заметок:\n[#local_k32_oct · 2026-10-05] Заметка "Октябрь": ${'Осенью много работы, вечерами тихо.'}`,
      memoryContext: null, injectedDocumentIds: ['local_k32_oct'], allowedFirstSeenDates: [], degradedReason: null,
      effectiveScope: 'wide',
    }),
    getAttachedNote: vi.fn().mockReturnValue(null), setAttachedNote: vi.fn(),
    getMessageCount: vi.fn().mockReturnValue(1), incrementMessageCount: vi.fn(), resetSession: vi.fn(),
  }),
}));

async function storedAnswer(): Promise<string> {
  let content = '';
  await waitFor(async () => {
    const d = ((await (await getLocalDb()).getAll('aiDialogues')) as AIDialogue[])[0];
    const m = d?.messages.find(x => x.role === 'assistant');
    expect(m).toBeDefined();
    content = m!.content;
  });
  return content;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  transport._resetStreamUnavailable();
  const db = await getLocalDb();
  for (const s of ['aiDialogues', 'documents'] as const) await db.clear(s);
  await db.put('documents', { id: NOTE, guestId: 'u1', title: 'Октябрь', currentVersion: 1, totalWords: 1, totalDuration: 0, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [] } as never);
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true, writable: true });
  useAiLimitStore.setState({ remaining: 10, limit: 10, reasoningRemaining: 10, resetsAt: new Date(Date.now() + 100_000), loaded: true, isAdmin: false } as never);
  vi.spyOn(LocalVersionService, 'getLatestContent').mockImplementation(async (id: string) =>
    id === NOTE ? `${EXCERPT} И ещё: ${REAL_QUOTE}, так уж повелось.` : null);
});

async function send(answer: string) {
  vi.spyOn(transport, 'streamChat').mockImplementation(async (params) => { params.onChunk(answer, null); return answer; });
  const { result } = renderHook(() => useAIChat(null, 'cbt'));
  await act(async () => { await result.current.sendMessage('Посмотри в других моих записях — как это связано?'); });
  return storedAnswer();
}

describe('К32-2: цитата из полного текста записи хода сохраняет кавычки', () => {
  it('настоящие слова человека из записи хода — в кавычках', async () => {
    const out = await send(`В октябре ты писал: «${REAL_QUOTE}» [#${NOTE}].`);
    expect(out).toContain(`«${REAL_QUOTE}»`);
  });
  it('КОНТРОЛЬ: слов нет ни в выдаче, ни в записи — кавычки сняты', async () => {
    const out = await send(`В октябре ты писал: «мне никто не нужен, я справлюсь сам» [#${NOTE}].`);
    expect(out).not.toContain('«мне никто не нужен, я справлюсь сам»');
  });
  // Мутация: не отсеивать скрытые (citeIds без фильтра hiddenCiteIds) → красный.
  it('КОНТРОЛЬ: запись скрыта от ИИ — её текст в сверку не идёт', async () => {
    const db = await getLocalDb();
    await db.put('documents', { id: NOTE, guestId: 'u1', title: 'Октябрь', currentVersion: 1, totalWords: 1, totalDuration: 0, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [], excludedFromAI: true } as never);
    const out = await send(`В октябре ты писал: «${REAL_QUOTE}» [#${NOTE}].`);
    expect(out).not.toContain(`«${REAL_QUOTE}»`);
  });
});
