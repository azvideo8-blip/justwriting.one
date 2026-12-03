// Шаг 1 быстрой синхронизации (владелец 30.11): дешёвый забор диалогов и разбора
// сразу при возврате во вкладку и раз в 15 с на видимой; выгрузка при уходе в фон;
// полный суточный забор ИИ-данных и дешёвый не идут разом.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useBackgroundSync } from '../useBackgroundSync';

const h = vi.hoisted(() => ({
  restoreAi: vi.fn(),
  restoreDocs: vi.fn(),
  flushPending: vi.fn(),
  syncPending: vi.fn(),
  head: vi.fn(),
  wipeMark: vi.fn(async (_uid: unknown, _head?: unknown) => true),
  pokeOn: false,
  startPoke: vi.fn(),
  stopPoke: vi.fn(),
}));

vi.mock('../../../../core/sync/syncPoke', () => ({ startSyncPoke: (...a: unknown[]) => h.startPoke(...a) }));

vi.mock('../../../../core/sync/syncHead', () => ({ fetchSyncHead: (...a: unknown[]) => h.head(...a) }));

vi.mock('../../../../core/sync/syncFlags', () => ({ syncPullByRevEnabled: async () => false, syncPokeEnabled: async () => h.pokeOn }));
vi.mock('../../../../core/sync/changeCursor', () => ({
  fetchServerCursor: async () => null, isServerCursorAhead: () => false, checkAndSyncCursor: async () => undefined,
}));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_fast' }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../services/AIRestoreService', () => ({
  restoreAIDataFromCloud: (...a: unknown[]) => h.restoreAi(...a),
  reattachOrphanedAnalysis: vi.fn().mockResolvedValue(undefined),
  continueEmbeddingDownload: vi.fn().mockResolvedValue({ embeddings: 0, failed: 0, markedSynced: 0, finished: true }),
}));
vi.mock('../../services/aiWipeMark', () => ({ applyAiWipeMark: (uid: unknown, head?: unknown) => h.wipeMark(uid, head) }));
vi.mock('../../services/AIEmbeddingService', () => ({ AIEmbeddingService: { syncPendingToCloud: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../../../../core/services/CloudSyncService', () => ({ CloudSyncService: { restoreMissingDocuments: (...a: unknown[]) => h.restoreDocs(...a) } }));
vi.mock('../../../../core/services/SyncService', () => ({
  SyncService: { syncPending: (...a: unknown[]) => h.syncPending(...a), sweepOrphanedDocuments: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { retryOversizedRecords: vi.fn(), flushPending: (...a: unknown[]) => h.flushPending(...a) },
}));
vi.mock('../../../../shared/activity/useActivityLogStore', () => ({ useActivityLogStore: { getState: () => ({ addActivity: vi.fn() }) } }));
vi.mock('../../../../core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
};
const incremental = () => h.restoreAi.mock.calls.filter(c => (c[1] as { sinceMs?: number } | undefined)?.sinceMs !== undefined).length;
const today = () => new Date().toISOString().slice(0, 10);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  Reflect.deleteProperty(window, 'requestIdleCallback');
  localStorage.clear();
  // Суточные шаги уже сделаны сегодня — в тестах видна только быстрая полоса.
  localStorage.setItem('notes_restore_done_date_u_fast', today());
  localStorage.setItem('ai_restore_done_date_u_fast', today());
  setHidden(false);
  h.restoreAi.mockResolvedValue({ skippedLocked: false, sectionFailed: false, failed: 0, maxUpdatedAt: 0 });
  h.restoreDocs.mockResolvedValue({ restored: 0, hasMore: false });
  h.flushPending.mockResolvedValue({ synced: 0, failed: 0, skippedLocked: false, skippedOversized: 0 });
  h.syncPending.mockResolvedValue(undefined);
  h.head.mockRejectedValue(new Error('нет sync_head'));
  h.pokeOn = false;
  h.startPoke.mockReturnValue(h.stopPoke);
});
afterEach(() => { vi.useRealTimers(); });

describe('быстрая полоса', () => {
  // Мутация: убрать runFast(false) из onVisibility → забор только через 5 с.
  it('возврат во вкладку — забор диалогов сразу, без паузы 5 с', async () => {
    renderHook(() => useBackgroundSync());
    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    const before = incremental();
    setHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(50);
    expect(incremental()).toBe(before + 1);
  });

  // Мутация: убрать опрос FAST_POLL_MS → красный.
  it('раз в 15 с на видимой вкладке — забор; на скрытой — нет', async () => {
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    const afterFirst = incremental();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(incremental()).toBe(afterFirst + 1);
    setHidden(true);
    const hiddenAt = incremental();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(incremental()).toBe(hiddenAt);
  });

  // Мутация: убрать flushOnHide → красный.
  it('уход в фон и pagehide — выгрузка очередей', async () => {
    renderHook(() => useBackgroundSync());
    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.flushPending).toHaveBeenCalledTimes(1);
    expect(h.syncPending).toHaveBeenCalledWith('u_fast');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.flushPending).toHaveBeenCalledTimes(2);
  });

  // Мутация: убрать проверку замка у полного забора → два забора ИИ-данных разом.
  it('полный суточный забор и дешёвый не идут разом', async () => {
    localStorage.removeItem('ai_restore_done_date_u_fast');
    let release: () => void = () => {};
    h.restoreAi.mockImplementation((_uid: string, opts?: { sinceMs?: number }) => opts?.sinceMs !== undefined
      ? new Promise(r => { release = () => r({ skippedLocked: false, sectionFailed: false, failed: 0, maxUpdatedAt: 0 }); })
      : Promise.resolve({ skippedLocked: false, sectionFailed: false, failed: 0 }));
    renderHook(() => useBackgroundSync());
    setHidden(true);
    setHidden(false);
    document.dispatchEvent(new Event('visibilitychange')); // дешёвый забор висит
    await vi.advanceTimersByTimeAsync(5_100);               // медленный проход дошёл до полного
    const full = h.restoreAi.mock.calls.filter(c => c[1] === undefined).length;
    expect(full, 'полный пошёл, пока дешёвый держит хранилища').toBe(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
  });

  // Ревью 0.11.33. Мутация: передавать countHolds и из тика → красный.
  it('удержания отказов считает медленный проход, а не тик 15 с', async () => {
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    const opts = () => h.restoreAi.mock.calls.map(c => c[1] as { sinceMs?: number; countHolds?: boolean } | undefined).filter(o => o?.sinceMs !== undefined);
    expect(opts().at(-1)?.countHolds).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(opts().at(-1)?.countHolds).toBe(false);
  });

  // 0049. Мутация: убрать ранний выход по совпавшей голове → красный (забор на каждом тике).
  it('голова не сдвинулась — тик не забирает; сдвинулась или не ответила — забирает', async () => {
    h.head.mockResolvedValue('{"rev":1}');
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);          // первый проход: голова новая — забор, отпечаток запомнен
    const first = incremental();
    expect(first).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(incremental(), 'голова та же, а забор пошёл').toBe(first);
    h.head.mockResolvedValue('{"rev":2}');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(incremental()).toBe(first + 1);
    h.head.mockRejectedValue(new Error('сеть'));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(incremental(), 'нет ответа — не «ничего не изменилось»').toBe(first + 2);
  });

  // 0054. Мутация: сверять отметку после peekPullRewind (или не сверять) → красный:
  // голова та же, ранний выход, перечитка после стирания на другом устройстве не идёт.
  it('отметка «стёрто» сверяется до заявки перечитки: та же голова, но заявка — забор', async () => {
    h.head.mockResolvedValue('{"rev":1,"wiped_at":"2026-12-03T12:00:00+00:00"}');
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    const first = incremental();
    h.wipeMark.mockImplementationOnce(async (uid: unknown) => {
      localStorage.setItem(`ai_pull_rewind_${String(uid)}`, '0');
      return true;
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.wipeMark).toHaveBeenCalledWith('u_fast', '{"rev":1,"wiped_at":"2026-12-03T12:00:00+00:00"}');
    expect(incremental(), 'голова та же, но стирание поставило перечитку').toBe(first + 1);
  });

  // CI 03.12 (fastLane seed 18): без новой отметки модуль стирания не грузится и заход
  // не ждёт лишнего. Мутация: убрать aiWipeMarkPending из условия → красный.
  it('отметки нет или она уже учтена — сверка не зовётся', async () => {
    h.head.mockResolvedValue('{"rev":1,"wiped_at":null}');
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(20_200);
    localStorage.setItem('ai_wiped_seen_u_fast', '2026-12-03T12:00:00+00:00');
    h.head.mockResolvedValue('{"rev":1,"wiped_at":"2026-12-03T12:00:00+00:00"}');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.wipeMark).not.toHaveBeenCalled();
  });

  // Шаг 2. Мутация: не звать startPoke / не останавливать на hidden → красный.
  it('флаг тычка: канал на видимой вкладке, закрыт при сворачивании; тычок — забор', async () => {
    h.pokeOn = true;
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.startPoke).toHaveBeenCalledWith('u_fast', expect.any(Function));
    const before = incremental();
    const onPoke = h.startPoke.mock.calls[0]![1] as () => void;
    onPoke();
    await vi.advanceTimersByTimeAsync(0);
    expect(incremental()).toBe(before + 1);
    setHidden(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(h.stopPoke).toHaveBeenCalledOnce();
  });

  it('флаг выключен — канала нет', async () => {
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.startPoke).not.toHaveBeenCalled();
  });

  // Ревью 0.11.33. Мутация: не смотреть cursorHeld → голова запомнена, второй тик без забора.
  it('курсор удержан отказом — голову не запоминаем, тик забирает снова', async () => {
    h.head.mockResolvedValue('{"rev":1}');
    h.restoreAi.mockResolvedValue({ skippedLocked: false, sectionFailed: false, failed: 0, maxUpdatedAt: 0, cursorHeld: true });
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    const first = incremental();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(incremental()).toBe(first + 1);
  });

  // Ревью 0.11.33. Мутация: не звать startPoke из тика → красный.
  it('флаг включился позже (вход в этой вкладке) — тик поднимает канал', async () => {
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(0);
    expect(h.startPoke).not.toHaveBeenCalled();
    h.pokeOn = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.startPoke).toHaveBeenCalledOnce();
  });

  // Дейлик 02.12 Н-3. Мутация: повтор без флага (runFastRef.current?.(true)) → красный.
  it('медленный проход во время идущего тика — повтор считает удержания', async () => {
    let release: () => void = () => {};
    let first = true;
    h.restoreAi.mockImplementation((_uid: string, opts?: { sinceMs?: number }) => {
      if (opts?.sinceMs !== undefined && first) {
        first = false;
        return new Promise(r => { release = () => r({ skippedLocked: false, sectionFailed: false, failed: 0, maxUpdatedAt: 0 }); });
      }
      return Promise.resolve({ skippedLocked: false, sectionFailed: false, failed: 0, maxUpdatedAt: 0 });
    });
    renderHook(() => useBackgroundSync());
    setHidden(true); setHidden(false);
    document.dispatchEvent(new Event('visibilitychange'));      // тик: забор висит
    await vi.advanceTimersByTimeAsync(5_100);                   // медленный проход упёрся в замок
    release();
    await vi.advanceTimersByTimeAsync(50);
    const last = h.restoreAi.mock.calls.map(c => c[1] as { sinceMs?: number; countHolds?: boolean } | undefined).filter(o => o?.sinceMs !== undefined).at(-1);
    expect(last?.countHolds).toBe(true);
  });
});
