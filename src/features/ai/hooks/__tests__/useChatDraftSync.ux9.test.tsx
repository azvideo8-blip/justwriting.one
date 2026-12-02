// UX-9: недописанная реплика и вложения переживают уход со страницы чата («набрал → /notes →
// /ai»), у каждого разговора свой черновик, а выход из аккаунта стирает всё; в localStorage
// черновик не попадает (при сейфе это был бы открытый текст на диске).
// Мутации: убрать запись в стор (ветку setDraft) → тест 1 красный; ключ без id разговора →
// тест 2 красный; убрать clearAll на account.reset → тест 3 красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';

vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u1' }) }));

import { useChatDraftSync } from '../useChatDraftSync';
import { useChatDraftStore, chatDraftKey, type DraftAttachment } from '../../store/useChatDraftStore';
import { initAiDomainEvents } from '../../subscribeDomainEvents';
import { emitDomainEvent } from '../../../../core/events/domainEvents';

const note: DraftAttachment = { documentId: 'local_n1', title: 'Сессия', content: 'тело' };

/** Страница чата в миниатюре: те же два useState, что в useAIPageData/useAttachmentManager. */
function usePage(dialogueId: string | null) {
  const [inputText, setInputText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<DraftAttachment[]>([]);
  useChatDraftSync({ dialogueId, inputText, setInputText, pendingAttachments, setPendingAttachments });
  return { inputText, setInputText, pendingAttachments, setPendingAttachments };
}

describe('useChatDraftSync (UX-9)', () => {
  beforeEach(() => { useChatDraftStore.getState().clearAll(); localStorage.clear(); });

  it('набрал → ушёл → вернулся: текст и вложения на месте, в localStorage ничего', () => {
    const first = renderHook(() => usePage(null));
    act(() => { first.result.current.setInputText('недописанная мысль'); first.result.current.setPendingAttachments([note]); });
    first.unmount();                         // /notes
    const back = renderHook(() => usePage(null));   // снова /ai
    expect(back.result.current.inputText).toBe('недописанная мысль');
    expect(back.result.current.pendingAttachments).toEqual([note]);
    expect(JSON.stringify({ ...localStorage })).not.toContain('недописанная');
  });

  it('у каждого разговора свой черновик; переход туда-обратно ничего не теряет', () => {
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => usePage(id), { initialProps: { id: null as string | null } });
    act(() => result.current.setInputText('в новом'));
    rerender({ id: 'dlg-1' });
    expect(result.current.inputText).toBe('');
    act(() => result.current.setInputText('в первом'));
    rerender({ id: null });
    expect(result.current.inputText).toBe('в новом');
    rerender({ id: 'dlg-1' });
    expect(result.current.inputText).toBe('в первом');
  });

  it('черновик нового разговора переезжает под id созданного', () => {
    const { result, rerender } = renderHook(({ id }: { id: string | null }) => usePage(id), { initialProps: { id: null as string | null } });
    act(() => result.current.setInputText('набрал, пока шёл ответ'));
    useChatDraftStore.getState().moveDraft(chatDraftKey('u1', null), chatDraftKey('u1', 'dlg-9'));
    rerender({ id: 'dlg-9' });
    expect(result.current.inputText).toBe('набрал, пока шёл ответ');
  });

  it('выход из аккаунта (account.reset) стирает все черновики', () => {
    const off = initAiDomainEvents();
    const first = renderHook(() => usePage(null));
    act(() => first.result.current.setInputText('личное'));
    first.unmount();
    emitDomainEvent({ type: 'account.reset' });
    return vi.waitFor(() => {
      expect(useChatDraftStore.getState().drafts).toEqual({});
      const again = renderHook(() => usePage(null));
      expect(again.result.current.inputText).toBe('');
      off();
    });
  });
});
