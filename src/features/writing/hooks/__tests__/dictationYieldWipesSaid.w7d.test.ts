// Аудит 03.12, область 7 (Н-4; мутация — startListening без keepSaid при уступке — красный): уступка микрофона метру (D-4) посреди сессии.
// Настоящие useDictation + useGuardedSpeechInput + useSpeechInput; подменены края:
// браузерное распознавание, метр (активен), тост, i18n, вставка (шпион), стор меты.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { showToast, append } = vi.hoisted(() => ({ showToast: vi.fn(), append: vi.fn() }));
vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, language: 'ru' }) }));
vi.mock('@/shared/hooks/useMicLevel', () => ({ useMicLevel: () => ({ level: 0.2, failed: false }) }));
vi.mock('@/features/writing/hooks/appendDictation', () => ({ appendDictation: append }));
vi.mock('@/features/writing/store/useSessionMetaStore', () => ({
  useSessionMetaStore: { getState: () => ({ savedDocumentId: null, draftNonce: 'draft-w7d' }) },
}));
vi.mock('@/shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: async () => true }) }));
vi.mock('@/app/useAuthStatus', () => ({ useAuthStatus: () => ({ user: null }) }));
vi.mock('@/core/crypto/useEncryptionStore', () => ({ useEncryptionStore: { getState: () => ({ getEncryptionEnabled: () => false }) } }));

import { useDictation } from '@/features/writing/hooks/useDictation';

const instances: Mock[] = [];
class Mock {
  continuous = false; interimResults = false; lang = '';
  onstart: (() => void) | null = null; onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => { setTimeout(() => this.onend?.(), 0); });
  abort = vi.fn(() => { setTimeout(() => this.onend?.(), 0); });
  constructor() { instances.push(this); }
}
const finalEvent = (i: number, transcript: string) =>
  ({ resultIndex: i, results: Object.assign([{ 0: { transcript }, isFinal: true }], { length: 1 }) });

beforeEach(() => { vi.clearAllMocks(); instances.length = 0; vi.useFakeTimers(); (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = Mock; });
afterEach(() => { vi.useRealTimers(); delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition; });

describe('W7-D: уступка метру посреди записи', () => {
  it('уже распознанное до audio-capture не выбрасывается перезапуском', async () => {
    const d = renderHook(() => useDictation());
    await act(async () => { d.result.current.toggle(); });
    const first = instances[0]!;
    act(() => { first.onstart?.(); first.onresult?.(finalEvent(0, 'MARKER_W7D_первая_минута')); });
    expect(d.result.current.liveText).toBe('MARKER_W7D_первая_минута');

    // Перезапуск движка (network/no-speech) встал на микрофон, занятый волной.
    act(() => { first.onerror?.({ error: 'audio-capture' }); });
    expect(instances.length, 'диктовка уступила и перезапустилась без волны').toBe(2);
    const second = instances[1]!;
    act(() => { second.onstart?.(); second.onresult?.(finalEvent(0, 'MARKER_W7D_хвост')); });

    // Человек жмёт «Стоп».
    await act(async () => { d.result.current.stop(); await vi.advanceTimersByTimeAsync(50); });
    const inserted = append.mock.calls.map(c => String(c[0])).join(' ');
    const toasted = showToast.mock.calls.map(c => String(c[0])).join(' ');
    expect(`${inserted} ${toasted}`, 'первая часть сказанного должна дойти до заметки или до человека').toContain('MARKER_W7D_первая_минута'); 
  });
});
