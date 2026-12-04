// 0.11.33, шаг 2: тычок — пустое событие в приватном канале своего uid после
// записи в облако; не чаще раза в секунду; без открытого канала — ничего.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ send: vi.fn(), on: vi.fn(), subscribe: vi.fn(), removeChannel: vi.fn(), channel: vi.fn() }));
const report = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/errors/reportError', () => ({ reportError: report }));
vi.mock('../../supabase/client', () => ({
  getSupabase: () => ({ channel: h.channel, removeChannel: h.removeChannel }),
}));

import { startSyncPoke, notifyWrite } from '../syncPoke';

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  h.send.mockResolvedValue('ok');
  h.removeChannel.mockResolvedValue('ok');
  const ch = { on: h.on, subscribe: h.subscribe, send: h.send };
  h.on.mockReturnValue(ch);
  h.channel.mockReturnValue(ch);
});

describe('syncPoke', () => {
  // Мутация: private: false или чужая тема → красный.
  it('канал — приватный, тема своего uid, своё событие себе не шлётся', () => {
    const stop = startSyncPoke('u1', vi.fn());
    expect(h.channel).toHaveBeenCalledWith('sync:u1', { config: { private: true, broadcast: { self: false } } });
    stop();
  });

  // Мутация: убрать SEND_GAP_MS → два тычка подряд.
  it('после записи — тычок, не чаще раза в секунду; канал закрыт — ничего', () => {
    notifyWrite();
    expect(h.send).not.toHaveBeenCalled();
    const stop = startSyncPoke('u1', vi.fn());
    vi.advanceTimersByTime(2_000);
    notifyWrite();
    notifyWrite();
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith({ type: 'broadcast', event: 'poke', payload: {} });
    vi.advanceTimersByTime(1_000);
    notifyWrite();
    expect(h.send).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(2_000);
    notifyWrite();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('пришедший тычок зовёт обработчик', () => {
    const onPoke = vi.fn();
    const stop = startSyncPoke('u1', onPoke);
    const handler = h.on.mock.calls[0]![2] as () => void;
    handler();
    expect(onPoke).toHaveBeenCalledOnce();
    stop();
  });

  // Ревью 0.11.33. Мутация: убрать MAX_BURST → 12 тычков, красный.
  it('без действия человека — не больше 10 тычков подряд; нажатие клавиши снимает предел', () => {
    const stop = startSyncPoke('u1', vi.fn());
    h.send.mockClear();
    for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(1_100); notifyWrite(); }
    expect(h.send).toHaveBeenCalledTimes(10);
    window.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(1_100);
    notifyWrite();
    expect(h.send).toHaveBeenCalledTimes(11);
    stop();
  });

  // Мутация: subscribe без обработчика статуса → красный.
  it('сбой канала попадает в журнал ошибок один раз', () => {
    report.mockClear();
    const stop = startSyncPoke('u1', vi.fn());
    const onStatus = h.subscribe.mock.calls.at(-1)![0] as (s: string, e?: Error) => void;
    onStatus('CHANNEL_ERROR', new Error('нет доступа'));
    onStatus('TIMED_OUT');
    onStatus('SUBSCRIBED');
    expect(report).toHaveBeenCalledOnce();
    stop();
  });

  // Журнал 04.12: «sync poke channel TIMED_OUT» в журнале читался «Не удалось синхронизировать».
  // Мутация: вернуть английский текст `sync poke channel ${status}` → красный.
  it('сбой канала назван тычком, а не сбоем синхронизации', async () => {
    vi.resetModules();
    const fresh = await import('../syncPoke');
    const { describeError } = await import('../../../shared/errors/describeError');
    report.mockClear();
    const stop = fresh.startSyncPoke('u1', vi.fn());
    const onStatus = h.subscribe.mock.calls.at(-1)![0] as (s: string, e?: Error) => void;
    onStatus('TIMED_OUT');
    const msg = (report.mock.calls[0]![0] as Error).message;
    expect(msg).toMatch(/Быстрое обновление/);
    expect(describeError(msg), 'журнал подменит текст общим «не удалось синхронизировать»').toBeNull();
    stop();
  });

  // Журнал 03.12: телефон уснул — подписанный канал отваливается и переподключается.
  // Мутация: убрать `!subscribed` → красный.
  it('обрыв уже подписанного канала в журнал не идёт', async () => {
    vi.resetModules();
    const fresh = await import('../syncPoke');
    report.mockClear();
    const stop = fresh.startSyncPoke('u1', vi.fn());
    const onStatus = h.subscribe.mock.calls.at(-1)![0] as (s: string, e?: Error) => void;
    onStatus('SUBSCRIBED');
    onStatus('CHANNEL_ERROR', new Error('обрыв'));
    onStatus('TIMED_OUT');
    expect(report).not.toHaveBeenCalled();
    stop();
  });
});
