// EC-1 (исследование 03.12, Ч-2): запасной callable после упавшего потока нёс
// контекст, собранный до потока. Заметку скрыли, пока поток шёл и падал, — запасного
// вызова нет. Мутация: убрать retryStillVisible перед запасным callableChat — красный.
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
      injectedDocumentIds: ['n_ec1'],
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


async function setup(hideDuringStream: boolean, hideId = 'n_ec1') {
  const db = await getLocalDb();
  await db.put('documents', { id: 'n_ec1', uuid: 'n_ec1-u', title: 'т', content: 'синтетика', updatedAt: 1 } as never);
  await db.put('documents', { id: 'n_hist', uuid: 'n_hist-u', title: 'т2', content: 'синтетика 2', updatedAt: 1 } as never);
  // Прошлый ответ в истории ссылается на n_hist — его пересказ едет в payload хода.
  await db.put('aiDialogues', { id: 'dlg-ec1', title: 'т', personaId: 'editor', personaName: 'Р', personaEmoji: '✍️', createdAt: 1, updatedAt: 1, messages: [
    { role: 'user', content: 'раньше', type: 'chat' }, { role: 'assistant', content: 'об этом [#n_hist]', type: 'chat' },
  ] } as AIDialogue);
  vi.spyOn(transport, 'streamChat').mockImplementation(async () => {
    if (hideDuringStream) await db.put('documents', { ...(await db.get('documents', hideId)), updatedAt: 2, excludedFromAI: true } as never);
    throw new Error('NETWORK_DROP');
  });
  const callableSpy = vi.spyOn(transport, 'callableChat').mockResolvedValue('ответ запасного пути');
  const { result } = renderHook(() => useAIChat('dlg-ec1', 'editor'));
  await waitFor(() => expect(result.current.dialogue?.messages).toBeDefined());
  await act(async () => { await result.current.sendMessage('вопрос').catch(() => {}); });
  return callableSpy;
}

describe('EC-1 Ч-2: запасной вызов чата сверяет видимость источников', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    transport._resetStreamUnavailable();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true, writable: true });
    useAiLimitStore.setState({ remaining: 10, limit: 10, used: 0, resetsAt: new Date(Date.now() + 100000), loaded: true, isAdmin: false });
    const db = await getLocalDb();
    for (const s of ['aiDialogues', 'documents'] as const) for (const k of await db.getAllKeys(s)) await db.delete(s, k);
  });

  it('заметку скрыли, пока поток шёл, — запасного вызова нет', async () => {
    expect(await setup(true)).not.toHaveBeenCalled();
  });

  it('заметку из прошлого ответа в истории скрыли, пока поток шёл, — запасного вызова нет', async () => {
    expect(await setup(true, 'n_hist')).not.toHaveBeenCalled();
  });

  it('КОНТРОЛЬ: заметка видима — запасной вызов идёт', async () => {
    expect(await setup(false)).toHaveBeenCalledTimes(1);
  });
});
