// EC-8 (исследование 03.12, W-4): заявка «перечитать с начала» (отметка неизвестна)
// держала полный забор ИИ-данных каждым тиком, пока проход не станет чистым; мусор в
// заявке не снимался никогда. Мутации: вернуть `aiClean &&` без `rewind === 0` — красный
// первый кейс; вернуть сравнение строк в clearPullRewind — красный третий.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fastPull } from '../useBackgroundSync';

const h = vi.hoisted(() => ({
  restoreAi: vi.fn(),
  restoreDocs: vi.fn(),
  flushPending: vi.fn(),
  syncPending: vi.fn(),
  head: vi.fn(),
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


const KEY = 'ai_pull_rewind_u_fast';
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.head.mockResolvedValue(null);
});

describe('EC-8: заявка перечитки', () => {
  it('«с начала» — исполняется один раз, даже если проход не чистый', async () => {
    localStorage.setItem(KEY, '0');
    h.restoreAi.mockResolvedValue({ failed: 1, maxUpdatedAt: 0 });
    await fastPull('u_fast', false, false);
    expect(h.restoreAi.mock.calls[0]?.[1]).toMatchObject({ sinceMs: expect.any(Number) });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('КОНТРОЛЬ: заявка с отметкой и неполный проход — держится до чистого', async () => {
    localStorage.setItem(KEY, '5000');
    h.restoreAi.mockResolvedValue({ failed: 1, maxUpdatedAt: 0 });
    await fastPull('u_fast', false, false);
    expect(localStorage.getItem(KEY)).toBe('5000');
  });

  it('мусор в заявке снимается после прохода', async () => {
    localStorage.setItem(KEY, 'abc');
    h.restoreAi.mockResolvedValue({ failed: 0, maxUpdatedAt: 0 });
    await fastPull('u_fast', false, false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
