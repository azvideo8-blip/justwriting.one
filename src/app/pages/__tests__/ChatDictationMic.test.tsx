// Владелец 03.12: микрофон в поле разговора с ИИ. Сказанное дописывается в поле
// (не заменяет набранное); на телефоне до первой записи — лист «Голосовой ввод»,
// с сейфом — всегда; старт — из нажатия «Записать».
//
// Мутации: заменить appendSpoken на «вернуть сказанное» → красный 1; на телефоне
// стартовать сразу без листа → красный 2; убрать ветку сейфа (decision 'vault') → красный 3.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

const s = vi.hoisted(() => ({
  onSessionEnd: null as null | ((t: string) => void),
  toggle: vi.fn(),
  vault: false,
}));

vi.mock('../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_mic' }) }));
vi.mock('../../../features/writing/hooks/useGuardedSpeechInput', async (orig) => ({
  ...(await orig<typeof import('../../../features/writing/hooks/useGuardedSpeechInput')>()),
  useGuardedSpeechInput: ({ onSessionEnd }: { onSessionEnd: (t: string) => void }) => {
    s.onSessionEnd = onSessionEnd;
    return { isListening: false, liveText: '', interimText: '', hasSupport: true, isVaultActive: s.vault, toggleListening: s.toggle };
  },
}));

const { ChatDictationMic } = await import('../ChatDictationMic');

function Harness({ isMobile, initial = '' }: { isMobile: boolean; initial?: string }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <output data-testid="field">{text}</output>
      <ChatDictationMic isMobile={isMobile} setInputText={setText} />
    </>
  );
}

const mic = () => screen.getByTestId('ai-dictation-mic');

describe('микрофон в разговоре с ИИ', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    s.toggle.mockClear();
    s.vault = false;
  });

  it('1. компьютер: нажатие запускает запись, сказанное дописывается к набранному', () => {
    render(<Harness isMobile={false} initial="Вопрос про сон" />);
    fireEvent.click(mic());
    expect(s.toggle).toHaveBeenCalledWith();
    act(() => s.onSessionEnd?.('  и ещё про утро '));
    expect(screen.getByTestId('field').textContent).toBe('Вопрос про сон и ещё про утро');
  });

  it('2. телефон, первый раз: сначала лист, запись — только из «Записать»', async () => {
    render(<Harness isMobile />);
    fireEvent.click(mic());
    expect(s.toggle).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'voice_sheet_record' }));
    expect(s.toggle).toHaveBeenCalledWith({ noticeHandled: true });
  });

  it('3. телефон с сейфом: лист каждый раз, даже после «Больше не показывать»', async () => {
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_V2('u_mic'), '1');
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_DISMISSED('u_mic'), '1');
    s.vault = true;
    render(<Harness isMobile />);
    fireEvent.click(mic());
    expect(await screen.findByText('voice_confirm_vault_desc')).toBeInTheDocument();
    expect(s.toggle).not.toHaveBeenCalled();
  });
});
