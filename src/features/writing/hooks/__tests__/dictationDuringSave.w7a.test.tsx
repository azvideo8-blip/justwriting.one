// Аудит 03.12, область 7 (Н-1): пунктуация диктовки приходит, пока «Сохранить» ждёт облако.
// Мутация: убрать waitForDictationDelivery из handleSave — красный.
// Настоящие: useWritingActions.handleSave, useDictation (доставка + сверка цели),
// appendDictation, useDraftAutosave + draftWriter (fake-indexeddb), cleanupDraftsAfterSave.
// Подменены края: распознавание (сессию закрывает «человек»), ИИ-пунктуация,
// облако (SyncService.syncOne / DataProvider.deleteDraft), тост, i18n.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const { guarded, punctuate, showToast, cloud } = vi.hoisted(() => ({
  guarded: {
    current: {
      isListening: false, liveText: '', interimText: '', hasSupport: true, isVaultActive: false,
      startListening: () => undefined, stopListening: () => undefined, cancel: () => undefined,
      toggleListening: async () => undefined,
    },
    props: { onSessionEnd: (_t: string): void => undefined } as { onSessionEnd: (t: string) => void },
  },
  punctuate: vi.fn(),
  showToast: vi.fn(),
  cloud: { syncOneCalled: false, releaseSync: (() => undefined) as () => void },
}));

vi.mock('../useGuardedSpeechInput', () => ({
  useGuardedSpeechInput: (props: { onSessionEnd: (t: string) => void }) => { guarded.props = props; return guarded.current; },
}));
vi.mock('../../../../shared/hooks/useMicLevel', () => ({ useMicLevel: () => ({ level: 0, failed: false }) }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, language: 'ru' }) }));
vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'desktop' }) }));
vi.mock('../../../../core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));
vi.mock('../../../../core/auth/accountReload', () => ({ onBeforeAccountReload: () => () => {}, isAccountReloadPending: () => false }));
vi.mock('../useLifeLog', () => ({ useLifeLog: () => ({ refresh: async () => undefined }) }));
vi.mock('../../../../core/settings/WritingSettingsContext', () => ({ useWritingSettings: () => ({ setLifeLogVisible: () => undefined }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: async () => false }) }));
vi.mock('../../../../core/services/SyncService', () => ({
  SyncService: {
    addToQueue: async () => undefined,
    // облако отвечает не сразу — как при обычной сети
    syncOne: () => new Promise<string>(r => { cloud.syncOneCalled = true; cloud.releaseSync = () => r('cloud-1'); }),
  },
}));
vi.mock('../../../../core/data', async (orig) => {
  const real = await orig<typeof import('../../../../core/data')>();
  return { ...real, DataProvider: new Proxy(real.DataProvider, { get: (t, p) => (p === 'deleteDraft' ? async () => undefined : Reflect.get(t, p)) }) };
});

import { registerDictationAi, useDictation } from '../useDictation';
import { useDraftAutosave } from '../useDraftAutosave';
import { useWritingActions } from '../useWritingActions';
import { StorageService } from '../../../../core/services/StorageService';
import { getLocalDb } from '../../../../core/storage/localDb';
import { useContentStore } from '../../store/useContentStore';
import { useTimerStore } from '../../store/useTimerStore';
import { useSessionMetaStore } from '../../store/useSessionMetaStore';
import type { AppUser } from '../../../../core/auth/types';

const user = { uid: 'w7a_user' } as AppUser;
const START = 'НАЧАЛО_W7A написано руками';
const SAID = 'MARKER_W7A_SAID';

function useScreen() {
  const c = useContentStore();
  const timer = useTimerStore();
  const meta = useSessionMetaStore();
  useDraftAutosave(user, {
    title: c.title, content: c.content, pinnedThoughts: c.pinnedThoughts ?? [], seconds: 0, wpm: 0,
    wordCount: c.wordCount, initialWordCount: c.initialWordCount, sessionStartTime: meta.sessionStartTime ?? undefined,
    activeSessionId: meta.activeSessionId, status: timer.status,
  });
  const actions = useWritingActions({
    session: { isGuest: false, userId: user.uid, setStatus: () => undefined, handleStart: () => undefined } as never,
    flow: { setSetupMode: () => undefined },
  });
  const dictation = useDictation();
  return { actions, dictation };
}

beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  useContentStore.setState({ content: START, title: '', pinnedThoughts: [], wordCount: 3, initialWordCount: 0, tags: [] });
  useTimerStore.setState({ status: 'writing' });
  useSessionMetaStore.getState().resetSessionMetadata();
  useSessionMetaStore.setState({ sessionStartTime: Date.now() });
  registerDictationAi({ punctuate, willPunctuate: () => ({ yes: true, remaining: 5 }), noteHidden: async () => false });
  const db = await getLocalDb(user.uid);
  await db.clear('drafts');
});

describe('W7-A: ответ пунктуации посреди «Сохранить»', () => {
  it('сказанное не пропадает молча: оно в сохранённой заметке, в редакторе, в черновике или в тосте с копированием', async () => {
    const saveNew = vi.spyOn(StorageService, 'saveNew');
    const screen = renderHook(() => useScreen());
    await waitFor(async () => {
      const db = await getLocalDb(user.uid);
      expect((await db.get('drafts', user.uid))?.content).toBe(START);
    }, { timeout: 3000 });

    // Сказал, нажал «стоп» — пошла пунктуация (до 15 с).
    let resolvePunct!: (v: { text: string; punctuated: boolean }) => void;
    punctuate.mockReturnValue(new Promise(r => { resolvePunct = r; }));
    act(() => { screen.result.current.dictation.toggle(); });
    act(() => { guarded.props.onSessionEnd(SAID); });

    // Тут же «Сохранить» → «Сохранить» в окне.
    let saving!: Promise<unknown>;
    act(() => { saving = screen.result.current.actions.handleSave({ title: '', tags: [] }); });
    // Пунктуация вернулась, пока сохранение уже нажато.
    await act(async () => { resolvePunct({ text: `${SAID}.`, punctuated: true }); await Promise.resolve(); await Promise.resolve(); });
    await waitFor(() => expect(cloud.syncOneCalled).toBe(true));
    await act(async () => { await new Promise(r => setTimeout(r, 100)); cloud.releaseSync(); await saving; });
    await act(async () => { await new Promise(r => setTimeout(r, 1500)); }); // дать автосохранению шанс

    const db = await getLocalDb(user.uid);
    const where = {
      savedNote: String((saveNew.mock.calls[0]?.[1] as { content?: string } | undefined)?.content ?? '').includes(SAID),
      editor: useContentStore.getState().content.includes(SAID),
      draft: String((await db.get('drafts', user.uid))?.content ?? '').includes(SAID),
      copyToast: showToast.mock.calls.some(c => String(c[0]).startsWith('voice_') && c[0] !== 'voice_no_punctuation_toast'),
    };
    // Сохранение дождалось вставки: сказанное — в самой сохранённой заметке.
    expect(where.savedNote, `сказанное не в заметке: ${JSON.stringify(where)}`).toBe(true);
  });
});
