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
}));

vi.mock('../../../../core/sync/syncFlags', () => ({ syncPullByRevEnabled: async () => false }));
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
});
