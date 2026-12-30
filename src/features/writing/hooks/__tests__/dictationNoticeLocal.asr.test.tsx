// local_asr (30.12, владелец: «поправь»): предупреждения перед записью при
// распознавании на устройстве не говорят, что звук уходит в Google/Apple, а
// текст — в ИИ. С сейфом то же: сейф здесь не обходится.
//
// Аудит безопасности 30.12: согласие на «звук не уходит» не засчитывается
// облачному движку — ни отметкой «видел», ни галочкой, ни листом, показанным
// для другого движка (C1–C3).
//
// Мутации: окно без проверки `localEngine` → N1/N2 красные (ключ браузера или
// сейфа); лист без ветки `notice.local` → S1 красный; строка офлайна без
// `!notice.local` → S2 красный; локальная отметка пишет V2 → C1 красный;
// локальная галочка пишет DISMISSED → C2 красный; noticeHandled без сверки
// `opts.local === localEngine` → C3 красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, act, render, screen } from '@testing-library/react';

const { state, mockConfirm, mockStart } = vi.hoisted(() => ({
  state: { vault: false, local: true },
  mockConfirm: vi.fn(async (_o: { message: string }) => true),
  mockStart: vi.fn(),
}));

vi.mock('../../../../shared/hooks/useSpeechInput', () => ({
  useSpeechInput: () => ({ isListening: false, startListening: mockStart, stopListening: vi.fn(), hasSupport: true, localEngine: state.local }),
}));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: mockConfirm }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ user: { uid: 'uid-local' } }) }));
vi.mock('../../../../core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: { getState: () => ({ getEncryptionEnabled: () => state.vault }) },
}));
vi.mock('../../../../core/sync/syncFlags', () => ({ localAsrEnabled: async () => true }));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
vi.mock('../../../../shared/components/ModalShell', () => ({
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

import { dismissVoiceNotice, useGuardedSpeechInput, voiceNoticeDecision } from '../useGuardedSpeechInput';
import { MobileVoiceNoticeSheet } from '../../components/MobileVoiceNoticeSheet';

async function confirmMessage(variant: 'note' | 'chat'): Promise<string> {
  const { result } = renderHook(() => useGuardedSpeechInput({ onSessionEnd: () => undefined, variant }));
  await act(async () => { await result.current.toggleListening(); });
  return mockConfirm.mock.calls[0]![0].message;
}

beforeEach(() => {
  mockConfirm.mockClear();
  mockStart.mockClear();
  localStorage.clear();
  state.vault = false;
  state.local = true;
});

describe('local_asr: окно перед записью (компьютер)', () => {
  it('N1: без сейфа — текст «на устройстве», в чате — свой', async () => {
    expect(await confirmMessage('note')).toBe('voice_confirm_desc_local');
    mockConfirm.mockClear(); localStorage.clear();
    expect(await confirmMessage('chat')).toBe('voice_confirm_desc_chat_local');
  });
  it('N2: с сейфом — тот же текст, не «вне сейфа»', async () => {
    state.vault = true;
    expect(await confirmMessage('note')).toBe('voice_confirm_desc_local');
  });
});

describe('local_asr: лист перед записью (телефон)', () => {
  it('S1: лист говорит «на устройстве», а не про Google/Apple и не текст сейфа', () => {
    render(<MobileVoiceNoticeSheet notice={{ vault: true, remaining: null, local: true }} onCancel={() => undefined} onRecord={() => undefined} />);
    expect(screen.getByText('voice_sheet_where_audio_local')).toBeTruthy();
    expect(screen.getByText('voice_sheet_where_text_local')).toBeTruthy();
    expect(screen.queryByText('voice_sheet_where_audio')).toBeNull();
    expect(screen.queryByText('voice_confirm_vault_desc')).toBeNull();
  });
  it('S2: без сети строки «без обработки» нет — знаки поставит модель', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      render(<MobileVoiceNoticeSheet notice={{ vault: false, remaining: null, local: true }} onCancel={() => undefined} onRecord={() => undefined} />);
      expect(screen.queryByText('voice_offline_before_start')).toBeNull();
    } finally {
      online.mockRestore();
    }
  });
});

describe('local_asr: согласие привязано к движку', () => {
  const UID = 'uid-local';
  it('C1: принял локальное — второй раз оно не спрашивается, а облачное покажется', async () => {
    expect(await confirmMessage('note')).toBe('voice_confirm_desc_local');
    mockConfirm.mockClear();
    const again = renderHook(() => useGuardedSpeechInput({ onSessionEnd: () => undefined }));
    await act(async () => { await again.result.current.toggleListening(); });
    expect(mockConfirm).not.toHaveBeenCalled();
    state.local = false;
    expect(await confirmMessage('note')).toBe('voice_confirm_desc');
  });
  it('C2: «Больше не показывать» под локальным листом не гасит облачный', () => {
    // Человек раньше диктовал через браузер: облачное предупреждение видел, галочки не ставил.
    localStorage.setItem(`jw_dictation_notice_seen_v2_${UID}`, '1');
    dismissVoiceNotice(UID, 'note', true);
    localStorage.setItem(`jw_dictation_notice_seen_local_${UID}`, '1');
    expect(voiceNoticeDecision(UID, false, 'note', true)).toBe('start');
    expect(voiceNoticeDecision(UID, false, 'note', false)).toBe('sheet');
  });
  it('C3: лист был про устройство, а стартует облачный — сначала облачное окно', async () => {
    state.local = false;
    const { result } = renderHook(() => useGuardedSpeechInput({ onSessionEnd: () => undefined }));
    await act(async () => { await result.current.toggleListening({ noticeHandled: true, local: true }); });
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm.mock.calls[0]![0].message).toBe('voice_confirm_desc');
  });
});
