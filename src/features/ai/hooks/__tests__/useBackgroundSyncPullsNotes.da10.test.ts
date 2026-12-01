// DA-10 (владелец 27.11): написал на телефоне — открытая на ПК вкладка не видела правки,
// пока её не скрыли и не открыли снова: проход фона раз в 120 с забирал ИИ-данные, но не
// заметки. Настоящий useBackgroundSync; подменены сервисы синка.
// Мутация: убрать вызов забора заметок из прохода — красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({
  enabled: true,
  byRev: true,
  pullNotes: vi.fn().mockResolvedValue({ downloaded: 0, reconciled: 0 }),
  checkAndSyncCursor: vi.fn().mockResolvedValue(undefined),
  server: '2026-11-27T10:00:00Z' as string | null,
}));

// 0049: голова изменений в этих тестах не отвечает — забор идёт как раньше.
vi.mock('../../../../core/sync/syncHead', () => ({ fetchSyncHead: async () => { throw new Error('нет sync_head'); } }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u_da10' }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => h.enabled }));
vi.mock('../../../../core/sync/syncFlags', () => ({ syncPullByRevEnabled: async () => h.byRev }));
vi.mock('../../../../core/sync/changeCursor', () => ({
  checkAndSyncCursor: h.checkAndSyncCursor,
  fetchServerCursor: vi.fn(async () => h.server),
  // Серверные отметки сравниваются как время — как в настоящем модуле.
  isServerCursorAhead: (server: string | null, seen: string | null) => Boolean(server) && (!seen || Date.parse(server!) > Date.parse(seen)),
}));
vi.mock('../../../../core/services/SyncService', () => ({
  SyncService: {
    syncPending: vi.fn().mockResolvedValue({ drained: 0, failed: 0 }),
    sweepOrphanedDocuments: vi.fn().mockResolvedValue({ enqueued: 0 }),
    pullNotes: h.pullNotes,
    isRevPullUnavailable: () => false,
  },
}));
vi.mock('../../../../core/services/CloudSyncService', () => ({
  CloudSyncService: { restoreMissingDocuments: vi.fn().mockResolvedValue({ restored: 0, hasMore: false }) },
}));
vi.mock('../../services/AIRestoreService', () => ({
  restoreAIDataFromCloud: vi.fn().mockResolvedValue({ skippedLocked: false, failed: 0, sectionFailed: false }),
  reattachOrphanedAnalysis: vi.fn().mockResolvedValue(undefined),
  continueEmbeddingDownload: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../services/AIEmbeddingService', () => ({ AIEmbeddingService: { syncPendingToCloud: vi.fn() } }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { retryOversizedRecords: vi.fn(), flushPending: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../services/pendingAnalysisDeletes', () => ({ retryPendingAnalysisDeletes: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../services/pendingLocalPurges', () => ({ retryPendingLocalPurges: vi.fn().mockResolvedValue(undefined) }));

import { useBackgroundSync } from '../useBackgroundSync';

describe('DA-10: проход фона забирает заметки', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.enabled = true;
    h.byRev = true;
    h.server = '2026-11-27T10:00:00Z';
    localStorage.clear();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    vi.useFakeTimers();
    Reflect.deleteProperty(window, 'requestIdleCallback');
  });
  afterEach(() => vi.useRealTimers());

  it('вкладка открыта: забор по rev; следующий — только когда на сервере что-то изменилось', async () => {
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(1);
    expect(h.pullNotes).toHaveBeenCalledWith('u_da10');
    // Сервер не менялся — второй проход не забирает (перепривязка читает весь список).
    await vi.advanceTimersByTimeAsync(120_000 + 5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(1);
    // На телефоне поправили заметку — отметка ушла вперёд.
    h.server = '2026-11-27T10:05:00Z';
    await vi.advanceTimersByTimeAsync(120_000 + 5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(2);
  });

  it('вкладка скрыта — фон не забирает (догонит забор по видимости)', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.pullNotes).not.toHaveBeenCalled();
  });

  it('без rev — проверка курсора, а не полный проход', async () => {
    h.byRev = false;
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.checkAndSyncCursor).toHaveBeenCalledWith('u_da10');
    expect(h.pullNotes).not.toHaveBeenCalled();
  });

  it('синхронизация выключена — ничего не забирается', async () => {
    h.enabled = false;
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.pullNotes).not.toHaveBeenCalled();
    expect(h.checkAndSyncCursor).not.toHaveBeenCalled();
  });

  // Дейлик 29.11 (Н-2): забор ничего не применил (сейф заперт, встал на занятой строке) —
  // отметку не съедаем, следующий проход заберёт снова. Мутация: ставить отметку всегда — красный.
  it.each([['сейф заперт', { locked: true }], ['забор встал на занятой строке', { paused: true }]])('%s — следующий проход забирает снова', async (_n, over) => {
    h.pullNotes.mockResolvedValueOnce({ downloaded: 0, reconciled: 0, ...over });
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000 + 5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(2);
  });

  // Ревью 0.11.30: отложенные строки — стойкий хвост, его каждый забор перечитывает сам.
  // Отметку он не держит, иначе полный забор шёл бы раз в 120 с.
  // Мутация: вернуть deferred в условие «чисто» — красный.
  it('отложенные строки отметку не держат — без нового изменения второго забора нет', async () => {
    h.pullNotes.mockResolvedValue({ downloaded: 0, reconciled: 0, deferred: 1 });
    renderHook(() => useBackgroundSync());
    await vi.advanceTimersByTimeAsync(5_100);
    await vi.advanceTimersByTimeAsync(120_000 + 5_100);
    expect(h.pullNotes).toHaveBeenCalledTimes(1);
    h.pullNotes.mockResolvedValue({ downloaded: 0, reconciled: 0 });
  });
});
