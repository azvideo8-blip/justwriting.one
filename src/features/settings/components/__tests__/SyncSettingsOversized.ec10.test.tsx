import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// EC-10 (исследование 03.12, W-6): «Синхронизировать данные ИИ» — записи больше лимита
// облака не ушли, а экран говорил только «Синхронизировано». Мутация: убрать чтение
// stores.skippedOversized в handleSyncDerived — красный.
const h = vi.hoisted(() => ({ showToast: vi.fn(), downloadAll: vi.fn() }));

vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ isAuthenticated: true, user: { uid: 'u-c4' } }) }));
vi.mock('../../../../app/useLoginModal', () => ({ useLoginModal: () => ({ openLoginModal: vi.fn() }) }));
vi.mock('../../../../core/sync/useSyncStatus', () => ({ useSyncStatus: () => ({ status: 'synced', pendingCount: 0, deadCount: 0, unsyncedCount: 0 }) }));
vi.mock('../../../../core/services/SyncService', () => ({
  SyncService: {
    syncPending: vi.fn(),
    getDeadCount: vi.fn().mockResolvedValue(0),
    syncAllUnlinked: vi.fn().mockResolvedValue({ synced: 0, failed: 0 }),
    downloadAllFromCloud: (...a: unknown[]) => h.downloadAll(...a),
  },
}));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ getOversizedRecordCount: vi.fn().mockResolvedValue(0) }));
vi.mock('../../../../core/storage/storagePersistence', () => ({ getStoragePersistenceStatus: vi.fn().mockResolvedValue(null), requestPersistentStorage: vi.fn() }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: h.showToast }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => vi.fn() }));

import { SyncSettingsSection } from '../SyncSettingsSection';
import { setCloudSyncEnabled } from '../../../../core/sync/cloudSyncEnabled';

describe('EC-10: слишком большие записи названы после синхронизации ИИ-данных', () => {
  beforeEach(() => { localStorage.clear(); h.showToast.mockClear(); setCloudSyncEnabled('u-c4', true); });

  const derived = (skippedOversized: number) => vi.fn().mockResolvedValue({
    summaries: { synced: 1 }, embeddings: { synced: 1 }, stores: { synced: 3, skippedOversized },
    totalSynced: 5, totalFailed: 0, skippedLocked: false,
  });

  it('две записи не ушли из-за размера — предупреждение', async () => {
    render(<SyncSettingsSection userId="u-c4" onSyncDerivedData={derived(2)} />);
    fireEvent.click(screen.getByTestId('sync-derived-data-btn'));
    await waitFor(() => expect(h.showToast).toHaveBeenCalledWith('settings_sync_oversized', 'warning'));
  });

  it('КОНТРОЛЬ: всё ушло — без предупреждения', async () => {
    render(<SyncSettingsSection userId="u-c4" onSyncDerivedData={derived(0)} />);
    fireEvent.click(screen.getByTestId('sync-derived-data-btn'));
    await waitFor(() => expect(h.showToast).toHaveBeenCalled());
    expect(h.showToast).not.toHaveBeenCalledWith('settings_sync_oversized', 'warning');
  });
});
