import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { useAIChat } from '../useAIChat';
import { getLocalDb, type AIDialogue } from '../../../../core/storage/localDb';
import * as transport from '../../utils/aiChatTransport';
import { useAiLimitStore } from '../../store/useAiLimitStore';

vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({
    language: 'ru',
    t: (k: string) => k,
  }),
}));
vi.mock('../../services/aiChatContext', () => ({
  useAIChatContext: () => ({
    buildContext: vi.fn().mockResolvedValue({
      userPortrait: null,
      customPersona: undefined,
      searchContext: '',
      memoryContext: null,
      injectedDocumentIds: [],
      allowedFirstSeenDates: [],
      degradedReason: null,
    }),
    getAttachedNote: vi.fn().mockReturnValue(null),
    setAttachedNote: vi.fn(),
    getMessageCount: vi.fn().mockReturnValue(1),
    incrementMessageCount: vi.fn(),
    resetSession: vi.fn(),
  }),
}));

// UX-4: пауза между запросами — состояние для кнопки отправки (cooldownLeft), а не
// красная ошибка. Мутация: убрать startCooldown() после ответа → первый тест красный;
// убрать clearCooldown() при сбое апстрима → второй красный.
describe('useAIChat: cooldownLeft (UX-4)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    transport._resetStreamUnavailable();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true, writable: true });
    useAiLimitStore.setState({ remaining: 10, limit: 10, used: 0, resetsAt: new Date(Date.now() + 100000), loaded: true, isAdmin: false });
    const db = await getLocalDb();
    for (const store of ['documents', 'versions', 'aiDialogues', 'aiSummaries', 'aiEmbeddings'] as const) {
      const all = await db.getAll(store);
      for (const rec of all) await db.delete(store, (rec as { id: string }).id || (rec as { documentId: string }).documentId);
    }
  });

  it('после ответа cooldownLeft считает паузу; ошибки нет', async () => {
    vi.spyOn(transport, 'streamChat').mockImplementation(async (opts) => { opts.onChunk('Ответ', ''); return 'Ответ'; });
    const { result } = renderHook(() => useAIChat(null, 'editor'));
    expect(result.current.cooldownLeft).toBe(0);
    await act(async () => { await result.current.sendMessage('Привет'); });
    expect(result.current.error).toBeNull();
    expect(result.current.cooldownLeft).toBeGreaterThan(0);
    expect(result.current.cooldownLeft).toBeLessThanOrEqual(10);
  });

  it('сбой апстрима снимает паузу — кнопка не ждёт зря', async () => {
    vi.spyOn(transport, 'streamChat').mockRejectedValue(new Error('UPSTREAM'));
    localStorage.setItem('jw_ai_cooldown_until', String(Date.now() + 5000));
    const { result } = renderHook(() => useAIChat(null, 'editor'));
    expect(result.current.cooldownLeft).toBeGreaterThan(0);
    localStorage.removeItem('jw_ai_cooldown_until'); // пауза кончилась — send проходит, но состояние хука ещё хранит остаток
    await act(async () => { await result.current.sendMessage('Привет'); });
    expect(result.current.cooldownLeft).toBe(0);
  });
});
