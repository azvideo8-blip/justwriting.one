// Локальное распознавание (флаг local_asr, tinyasr) через тот же useSpeechInput.
// · Второй проход переписывает закреплённое целиком: слот [0] заменяется, а не
//   уезжает новой фразой, как у Яндекса (L1).
// · Без Web Speech (Firefox) диктовка есть, если включён локальный движок (L2).
// · Первая запись качает модель: «Стоп» ждёт её дольше двух секунд (L3).
// · Модель не загрузилась — предупреждение, запись закрывается (L4).
//
// Мутации: убрать `!recognition.replacesFinals` → L1 красный; `hasSupport` без
// локального движка → L2 красный; страховка остановки без `stopWatchdogMs` → L3
// красный; LOCAL_ASR_DOWNLOADING как обычный сбой → L3 красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSpeechInput } from '../useSpeechInput';
import { LanguageProvider } from '../../i18n';

const { showToastMock, instances } = vi.hoisted(() => ({ showToastMock: vi.fn(), instances: [] as unknown[] }));
vi.mock('../../components/Toast', () => ({ useToast: () => ({ showToast: showToastMock }) }));
vi.mock('../../asr/TinyAsrRecognition', () => {
  class Local {
    continuous = false; interimResults = false; lang = '';
    readonly replacesFinals = true;
    readonly stopWatchdogMs = 180_000;
    onstart: (() => void) | null = null; onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
    start = vi.fn(); stop = vi.fn(); abort = vi.fn();
    constructor() { instances.push(this); }
  }
  return {
    TinyAsrRecognition: Local,
    localAsrSupported: () => true,
    LOCAL_ASR_DOWNLOADING: 'local-asr-downloading',
    LOCAL_ASR_UNAVAILABLE: 'local-asr-unavailable',
  };
});

interface Rec { onstart: (() => void) | null; onresult: ((e: unknown) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null; stop: ReturnType<typeof vi.fn> }
function ev(committed: string, pending = '') {
  const r = [{ 0: { transcript: committed }, isFinal: true }, { 0: { transcript: pending }, isFinal: false }];
  return { resultIndex: 0, results: Object.assign(r, { length: 2 }) };
}
function mount(localEngine = true) {
  const onSessionEnd = vi.fn();
  const { result } = renderHook(() => useSpeechInput({ onSessionEnd, localEngine }), { wrapper: LanguageProvider });
  act(() => { result.current.startListening(); });
  const rec = instances[0] as Rec;
  act(() => { rec.onstart?.(); });
  return { result, rec, onSessionEnd };
}

beforeEach(() => {
  instances.length = 0;
  showToastMock.mockClear();
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

describe('диктовка: локальный движок', () => {
  it('L1: второй проход переписывает закреплённое — без удвоения, с меткой local', () => {
    const { result, rec, onSessionEnd } = mount();
    act(() => { rec.onresult?.(ev('пошёл в парк', 'там')); });
    expect(result.current.liveText).toBe('пошёл в парк там');
    act(() => { rec.onresult?.(ev('Пришёл в парк. Там тихо.')); });
    act(() => { result.current.stopListening(); rec.onend?.(); });
    expect(onSessionEnd).toHaveBeenCalledTimes(1);
    expect(onSessionEnd).toHaveBeenCalledWith('Пришёл в парк. Там тихо.', { local: true });
  });

  it('L2: без Web Speech диктовка есть только с локальным движком', () => {
    const on = renderHook(() => useSpeechInput({ onSessionEnd: vi.fn(), localEngine: true }), { wrapper: LanguageProvider });
    expect(on.result.current.hasSupport).toBe(true);
    expect(on.result.current.localEngine).toBe(true);
    const off = renderHook(() => useSpeechInput({ onSessionEnd: vi.fn() }), { wrapper: LanguageProvider });
    expect(off.result.current.hasSupport).toBe(false);
  });

  it('L3: модель качается — тост-сведение, «Стоп» ждёт её, сказанное доходит', () => {
    const { result, rec, onSessionEnd } = mount();
    act(() => { rec.onerror?.({ error: 'local-asr-downloading' }); });
    expect(showToastMock).toHaveBeenCalledWith(expect.any(String), 'info');
    expect(result.current.isListening).toBe(true);
    act(() => { result.current.stopListening(); });
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(onSessionEnd).not.toHaveBeenCalled();
    act(() => { rec.onresult?.(ev('Сказал, пока качалось.')); rec.onend?.(); });
    expect(onSessionEnd).toHaveBeenCalledWith('Сказал, пока качалось.', { local: true });
  });

  it('L4: модель не загрузилась — предупреждение, запись закрыта', () => {
    const { result, rec } = mount();
    act(() => { rec.onerror?.({ error: 'local-asr-unavailable' }); rec.onend?.(); });
    expect(showToastMock).toHaveBeenCalledWith(expect.any(String), 'warning');
    expect(result.current.isListening).toBe(false);
  });
});
