import { create } from 'zustand';

/** Вложение, как его держит страница чата до отправки. */
export interface DraftAttachment {
  documentId: string;
  title: string;
  content: string;
  lastSessionAt?: number | undefined;
}

export interface ChatDraft {
  text: string;
  attachments: DraftAttachment[];
}

const EMPTY: ChatDraft = { text: '', attachments: [] };

/**
 * UX-9: недописанная реплика и приложенные заметки переживают уход со страницы чата
 * («сходил в Заметки свериться»). Только в памяти вкладки, на диск (хранилище браузера)
 * не пишется: при включённом сейфе это был бы открытый личный текст. Ключ — аккаунт + id
 * разговора (новый разговор — свой ключ), так что чужой черновик не покажется и без
 * сброса; при выходе и смене аккаунта (`account.reset`) стор чистится целиком.
 */
interface ChatDraftState {
  drafts: Record<string, ChatDraft>;
  setDraft: (key: string, draft: ChatDraft) => void;
  /** Черновик нового разговора переехал под id созданного: набранное во время ответа не теряется. */
  moveDraft: (from: string, to: string) => void;
  clearAll: () => void;
}

export const useChatDraftStore = create<ChatDraftState>((set) => ({
  drafts: {},
  setDraft: (key, draft) => set((s) => {
    const next = { ...s.drafts };
    if (!draft.text && draft.attachments.length === 0) delete next[key];
    else next[key] = draft;
    return { drafts: next };
  }),
  moveDraft: (from, to) => set((s) => {
    const d = s.drafts[from];
    if (!d) return s;
    const next = { ...s.drafts, [to]: d };
    delete next[from];
    return { drafts: next };
  }),
  clearAll: () => set({ drafts: {} }),
}));

export const NEW_DIALOGUE_KEY = 'new';

export function chatDraftKey(uid: string | null | undefined, dialogueId: string | null): string {
  return `${uid ?? 'guest'}|${dialogueId ?? NEW_DIALOGUE_KEY}`;
}

export function readChatDraft(key: string): ChatDraft {
  return useChatDraftStore.getState().drafts[key] ?? EMPTY;
}
