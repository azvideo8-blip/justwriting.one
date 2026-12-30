// Владелец 03.12: микрофон в поле разговора с ИИ. Сказанное дописывается в поле
// (не заменяет набранное); на телефоне до первой записи — лист «Голосовой ввод»,
// с сейфом — всегда; старт — из нажатия «Записать».
//
// Мутации: заменить appendSpoken на «вернуть сказанное» → красный 1; на телефоне
// стартовать сразу без листа или лист без notice.chat → красный 2; убрать ветку сейфа (decision 'vault') → красный 3.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

const s = vi.hoisted(() => ({
  onSessionEnd: null as null | ((t: string) => void),
  onUnmountText: null as null | ((t: string) => void),
  showToast: vi.fn(),
  toggle: vi.fn(),
  vault: false,
  local: false,
}));

vi.mock('../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_mic' }) }));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: s.showToast }) }));
vi.mock('../../../features/writing/hooks/useGuardedSpeechInput', async (orig) => ({
  ...(await orig<typeof import('../../../features/writing/hooks/useGuardedSpeechInput')>()),
  useGuardedSpeechInput: ({ onSessionEnd, onUnmountText }: { onSessionEnd: (t: string) => void; onUnmountText?: (t: string) => void }) => {
    s.onSessionEnd = onSessionEnd;
    s.onUnmountText = onUnmountText ?? null;
    return { isListening: false, liveText: '', interimText: '', hasSupport: true, isVaultActive: s.vault, localEngine: s.local, toggleListening: s.toggle };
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
    s.showToast.mockClear();
    s.vault = false;
    s.local = false;
  });

  // Аудит 0.11.63 (Qoder, Н-3): «Сейф: голос передаётся открытым текстом» при
  // распознавании на устройстве неправда. Мутация: убрать `!session.localEngine` → V1 красный.
  it('V1: сейф и распознавание на устройстве — подпись без «открытым текстом»; без local — с ним', () => {
    s.vault = true;
    s.local = true;
    render(<Harness isMobile={false} />);
    expect(mic().getAttribute('aria-label')).toBe('voice_start');
    cleanup();
    s.local = false;
    render(<Harness isMobile={false} />);
    expect(mic().getAttribute('aria-label')).toBe('voice_start (voice_vault_badge)');
  });

  it('1. компьютер: нажатие запускает запись, сказанное дописывается к набранному', () => {
    render(<Harness isMobile={false} initial="Вопрос про сон" />);
    fireEvent.click(mic());
    expect(s.toggle).toHaveBeenCalledWith();
    act(() => s.onSessionEnd?.('  и ещё про утро '));
    expect(screen.getByTestId('field').textContent).toBe('Вопрос про сон и ещё про утро');
  });

  it('2. телефон, первый раз: сначала лист (про чат, без пунктуации), запись — только из «Записать»', async () => {
    render(<Harness isMobile />);
    fireEvent.click(mic());
    expect(s.toggle).not.toHaveBeenCalled();
    expect(await screen.findByText('voice_sheet_where_text_chat')).toBeInTheDocument();
    expect(screen.queryByText('voice_sheet_where_text')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'voice_sheet_record' }));
    expect(s.toggle).toHaveBeenCalledWith({ noticeHandled: true, local: false });
  });

  it('3. телефон с сейфом: лист каждый раз, даже после «Больше не показывать»', async () => {
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_V2('u_mic'), '1');
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_DISMISSED('u_mic'), '1');
    s.vault = true;
    render(<Harness isMobile />);
    fireEvent.click(mic());
    expect(await screen.findByText('voice_confirm_vault_desc_chat')).toBeInTheDocument();
    expect(s.toggle).not.toHaveBeenCalled();
  });

  // Мутация: убрать onUnmountText → красный 4.
  it('4. ушли из чата посреди записи — сказанное предлагается скопировать', () => {
    render(<Harness isMobile={false} />);
    s.onUnmountText?.('недосказанное');
    expect(s.showToast).toHaveBeenCalledWith('voice_left_screen_copy', 'warning', expect.objectContaining({ label: 'voice_copy_text' }), expect.anything());
  });
});
