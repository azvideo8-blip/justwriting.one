// Аудит 03.12, область 7 (Н-3; мутация — убрать flushRaw из useDictation — красный): сказанное между «Стоп» и ответом пунктуации.
// Настоящие: useDictation (доставка), useDraftAutosave + useSyncUnloadSave/useVisibilitySave,
// draftWriter (fake-indexeddb, localStorage). Подменены края: распознавание
// (сессию закрыл «Стоп»/уход в фон), ИИ-пунктуация (ещё не ответила), облако, тост, i18n.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const { guarded, punctuate } = vi.hoisted(() => ({
  guarded: {
    current: {
      isListening: false, liveText: '', interimText: '', hasSupport: true, isVaultActive: false,
      startListening: () => undefined, stopListening: () => undefined, cancel: () => undefined,
      toggleListening: async () => undefined,
    },
    props: { onSessionEnd: (_t: string): void => undefined } as { onSessionEnd: (t: string) => void },
  },
  punctuate: vi.fn(),
}));

vi.mock('../useGuardedSpeechInput', () => ({
  useGuardedSpeechInput: (props: { onSessionEnd: (t: string) => void }) => { guarded.props = props; return guarded.current; },
}));
vi.mock('../../../../shared/hooks/useMicLevel', () => ({ useMicLevel: () => ({ level: 0, failed: false }) }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, language: 'ru' }) }));
vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'mobile' }) }));
vi.mock('../../../../core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => false }));
vi.mock('../../../../core/auth/accountReload', () => ({ onBeforeAccountReload: () => () => {}, isAccountReloadPending: () => false }));

import { registerDictationAi, useDictation } from '../useDictation';
import { useDraftAutosave } from '../useDraftAutosave';
import { getLocalDb } from '../../../../core/storage/localDb';
import { useContentStore } from '../../store/useContentStore';
import { useTimerStore } from '../../store/useTimerStore';
import { useSessionMetaStore } from '../../store/useSessionMetaStore';
import type { AppUser } from '../../../../core/auth/types';

const user = { uid: 'w7c_user' } as AppUser;
const START = 'НАЧАЛО_W7C';
const SAID = 'MARKER_W7C_SAID';

function useScreen() {
  const c = useContentStore();
  const timer = useTimerStore();
  const meta = useSessionMetaStore();
  useDraftAutosave(user, {
    title: c.title, content: c.content, pinnedThoughts: c.pinnedThoughts ?? [], seconds: 0, wpm: 0,
    wordCount: c.wordCount, initialWordCount: c.initialWordCount, sessionStartTime: meta.sessionStartTime ?? undefined,
    activeSessionId: meta.activeSessionId, status: timer.status,
  });
  return useDictation();
}

beforeEach(async () => {
  localStorage.clear();
  useContentStore.setState({ content: START, title: '', pinnedThoughts: [], wordCount: 1, initialWordCount: 0, tags: [] });
  useTimerStore.setState({ status: 'writing' });
  useSessionMetaStore.getState().resetSessionMetadata();
  registerDictationAi({ punctuate, willPunctuate: () => ({ yes: true, remaining: 5 }), noteHidden: async () => false });
  const db = await getLocalDb(user.uid);
  await db.clear('drafts');
});

describe('W7-C: сказанное ждёт пунктуацию только в памяти', () => {
  it('уход вкладки (pagehide/hidden) после «Стоп» сохраняет сказанное хоть в одном адресе', async () => {
    const screen = renderHook(() => useScreen());
    await waitFor(async () => {
      const db = await getLocalDb(user.uid);
      expect((await db.get('drafts', user.uid))?.content).toBe(START);
    }, { timeout: 3000 });

    punctuate.mockReturnValue(new Promise(() => undefined)); // сеть/фон: ответа пока нет
    act(() => { screen.result.current.toggle(); });
    act(() => { guarded.props.onSessionEnd(SAID); }); // «Стоп» (или MB-10: уход в фон) — движок отдал текст

    // Вкладка уходит: телефон свернул приложение / человек закрыл вкладку.
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      await new Promise(r => setTimeout(r, 1500));
    });

    const db = await getLocalDb(user.uid);
    const where = {
      idbDraft: String((await db.get('drafts', user.uid))?.content ?? '').includes(SAID),
      unloadCopy: (localStorage.getItem(`draft-${user.uid}`) ?? '').includes(SAID),
    };
    expect(Object.values(where).some(Boolean), `сказанное нигде на диске: ${JSON.stringify(where)}`).toBe(true); 
  });
});
