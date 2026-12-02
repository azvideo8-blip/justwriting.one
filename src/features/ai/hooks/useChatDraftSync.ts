import { useEffect, useRef } from 'react';
import { chatDraftKey, readChatDraft, useChatDraftStore, type DraftAttachment } from '../store/useChatDraftStore';
import { getCurrentUser } from '../../../core/auth';

/**
 * UX-9: зеркалит поле ввода и вложения страницы чата в память (`useChatDraftStore`)
 * под ключом «аккаунт + разговор». Уход на другой экран и возврат, как и переход между
 * разговорами, возвращают недописанное.
 *
 * Один эффект: при смене ключа (и при монтировании) черновик только ЗАГРУЖАЕТСЯ в
 * состояние — писать старые значения под новый ключ нельзя; запись идёт со следующего
 * рендера, когда ключ не менялся.
 */
export function useChatDraftSync(p: {
  dialogueId: string | null;
  inputText: string;
  setInputText: (text: string) => void;
  pendingAttachments: DraftAttachment[];
  setPendingAttachments: (a: DraftAttachment[]) => void;
}): void {
  const { dialogueId, inputText, setInputText, pendingAttachments, setPendingAttachments } = p;
  const key = chatDraftKey(getCurrentUser()?.uid, dialogueId);
  const loadedKey = useRef<string | null>(null);
  useEffect(() => {
    if (loadedKey.current !== key) {
      loadedKey.current = key;
      const d = readChatDraft(key);
      if (d.text !== inputText) setInputText(d.text);
      if (d.attachments !== pendingAttachments && (d.attachments.length > 0 || pendingAttachments.length > 0)) {
        setPendingAttachments(d.attachments);
      }
      return;
    }
    useChatDraftStore.getState().setDraft(key, { text: inputText, attachments: pendingAttachments });
  }, [key, inputText, pendingAttachments, setInputText, setPendingAttachments]);
}
