import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { useAIChat } from '../useAIChat';
import { getLocalDb } from '../../../../core/storage/localDb';
import * as transport from '../../utils/aiChatTransport';
import { useAiLimitStore } from '../../store/useAiLimitStore';
import { ARCHIVE_COUNT_MARK, ARCHIVE_TURN_MARK } from '../../../../shared/ai/archiveAnswerRule';

/**
 * AQ-4 (владелец 12.12): вопрос о количестве или сумме сам идёт с рассуждением.
 * Мутации: убрать проверку метки счёта, флага или остатка лимита рассуждений —
 * краснеет свой случай ниже.
 */

let searchContext = '';
let flagOn = true;
vi.mock('../../../../core/sync/syncFlags', async (orig) => ({
  ...(await orig<typeof import('../../../../core/sync/syncFlags')>()),
  answerCountReasoningEnabled: vi.fn(async () => flagOn),
}));
vi.mock('../../../../core/auth', async (orig) => ({
  ...(await orig<typeof import('../../../../core/auth')>()),
  getCurrentUser: () => ({ uid: 'u1', displayName: null }),
}));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ language: 'ru', t: (k: string) => k }),
}));
vi.mock('../../services/aiChatContext', () => ({
  useAIChatContext: () => ({
    buildContext: vi.fn(async () => ({
      userPortrait: null,
      customPersona: undefined,
      searchContext,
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

const NOTES = '[Возможно релевантные заметки]\n[#a1 · 2026-11-03]\nЗаметка 1: "Бассейн"\nсходила в бассейн';
const COUNT_CTX = `${ARCHIVE_TURN_MARK}\n${ARCHIVE_COUNT_MARK}\n\n${NOTES}`;
const PLAIN_CTX = `${ARCHIVE_TURN_MARK}\n\n${NOTES}`;

async function sentReasoning(opts: { ctx: string; flag?: boolean; reasoningLeft?: number; userReasoning?: boolean; serverRefuses?: boolean }): Promise<boolean | undefined> {
  return (await sendTurn(opts)).sent.at(-1);
}

async function sendTurn(opts: { ctx: string; flag?: boolean; reasoningLeft?: number; userReasoning?: boolean; serverRefuses?: boolean; streamOff?: boolean }) {
  searchContext = opts.ctx;
  flagOn = opts.flag ?? true;
  useAiLimitStore.setState({
    remaining: 10, limit: 10, reasoningRemaining: opts.reasoningLeft ?? 10, resetsAt: new Date(Date.now() + 100_000), loaded: true, isAdmin: false,
  } as never);
  const sent: Array<boolean | undefined> = [];
  // Запасной вызов после отказа потока — callableChat.
  vi.spyOn(transport, 'callableChat').mockImplementation(async (params) => {
    sent.push(params.reasoning);
    if (params.reasoning && opts.serverRefuses && opts.streamOff) throw new Error('REASONING_LIMIT');
    return 'Один раз [#a1].';
  });
  if (opts.streamOff) transport._markStreamUnavailable();
  vi.spyOn(transport, 'streamChat').mockImplementation(async (params) => {
    sent.push(params.reasoning);
    if (params.reasoning && opts.serverRefuses) throw new Error('REASONING_LIMIT');
    const full = params.reasoning ? 'ХОД МЫСЛИ:\nсчитаю\nОТВЕТ:\nОдин раз [#a1].' : 'Один раз [#a1].';
    params.onChunk(full, null);
    return full;
  });
  const { result } = renderHook(() => useAIChat(null, 'cbt', undefined, opts.userReasoning ?? false));
  let id: string | null = null;
  await act(async () => { id = await result.current.sendMessage('Сколько раз я ходила в бассейн в ноябре?'); });
  return { sent, id, error: result.current.error };
}

describe('AQ-4: вопрос о счёте идёт с рассуждением', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    transport._resetStreamUnavailable();
    const db = await getLocalDb();
    for (const rec of await db.getAll('aiDialogues')) await db.delete('aiDialogues', (rec as { id: string }).id);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true, writable: true });
  });

  it('метка счёта и флаг — ход с рассуждением', async () => {
    expect(await sentReasoning({ ctx: COUNT_CTX })).toBe(true);
  });

  it('без метки счёта — как выбрал человек (выключено)', async () => {
    expect(await sentReasoning({ ctx: PLAIN_CTX })).toBe(false);
  });

  it('флаг выключен — без рассуждения', async () => {
    expect(await sentReasoning({ ctx: COUNT_CTX, flag: false })).toBe(false);
  });

  it('лимит рассуждений кончился — обычный ход, а не отказ', async () => {
    expect(await sentReasoning({ ctx: COUNT_CTX, reasoningLeft: 0 })).toBe(false);
  });

  it('рассуждение включено человеком — остаётся включённым и без метки', async () => {
    expect(await sentReasoning({ ctx: PLAIN_CTX, userReasoning: true })).toBe(true);
  });

  // Аудит 12.12-2, Н-2. Мутация: убрать повтор в plainOnReasoningLimit → красный.
  it('сервер отказал по лимиту рассуждений на авто-ходу — ход повторяется обычным, отказа нет', async () => {
    const r = await sendTurn({ ctx: COUNT_CTX, serverRefuses: true });
    expect(r.sent).toEqual([true, false]);
    expect(r.error).toBeNull();
    expect(r.id).not.toBeNull();
  });

  // Аудит 13.12 выпуска 0.11.53: второй вход — поток недоступен (после 404), ход идёт
  // прямым вызовом. Мутация: в этой ветке не брать отказ (`throw e` вместо
  // takeAutoReasoningRefusal) → красный.
  it('поток недоступен: отказ по лимиту рассуждений на авто-ходу — ход повторяется обычным', async () => {
    const r = await sendTurn({ ctx: COUNT_CTX, serverRefuses: true, streamOff: true });
    expect(r.sent).toEqual([true, false]);
    expect(r.error).toBeNull();
    expect(r.id).not.toBeNull();
  });

  it('контроль: рассуждение включил человек — отказ сервера остаётся отказом', async () => {
    const r = await sendTurn({ ctx: PLAIN_CTX, userReasoning: true, serverRefuses: true });
    expect(r.sent).toEqual([true]);
    expect(r.error).toBe('Лимит рассуждений исчерпан');
  });
});
