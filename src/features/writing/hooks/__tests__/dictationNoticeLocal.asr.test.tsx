// local_asr (30.12, владелец: «поправь»): предупреждения перед записью при
// распознавании на устройстве не говорят, что звук уходит в Google/Apple, а
// текст — в ИИ. С сейфом то же: сейф здесь не обходится.
//
// Мутации: окно без проверки `localEngine` → N1/N2 красные (ключ браузера или
// сейфа); лист без ветки `notice.local` → S1 красный; строка офлайна без
// `!notice.local` → S2 красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, act, render, screen } from '@testing-library/react';

const { state, mockConfirm } = vi.hoisted(() => ({
  state: { vault: false },
  mockConfirm: vi.fn(async (_o: { message: string }) => true),
}));

vi.mock('../../../../shared/hooks/useSpeechInput', () => ({
  useSpeechInput: () => ({ isListening: false, startListening: vi.fn(), stopListening: vi.fn(), hasSupport: true, localEngine: true }),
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

import { useGuardedSpeechInput } from '../useGuardedSpeechInput';
import { MobileVoiceNoticeSheet } from '../../components/MobileVoiceNoticeSheet';

async function confirmMessage(variant: 'note' | 'chat'): Promise<string> {
  const { result } = renderHook(() => useGuardedSpeechInput({ onSessionEnd: () => undefined, variant }));
  await act(async () => { await result.current.toggleListening(); });
  return mockConfirm.mock.calls[0]![0].message;
}

beforeEach(() => {
  mockConfirm.mockClear();
  localStorage.clear();
  state.vault = false;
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
