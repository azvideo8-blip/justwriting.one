import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// Ревью 03.12 (Nit5): «Синхронизировать данные ИИ» отказала, потому что отметка 0054
// «данные ИИ стёрты» не прочиталась — это «нужна сеть», а не непонятный сбой.
// Мутация: убрать ветку AI_WIPE_MARK_UNKNOWN → error_generic_action → красный.
const h = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ isAuthenticated: true, user: { uid: 'u-wm' } }) }));
vi.mock('../../../../app/useLoginModal', () => ({ useLoginModal: () => ({ openLoginModal: vi.fn() }) }));
vi.mock('../../../../core/sync/useSyncStatus', () => ({ useSyncStatus: () => ({ status: 'synced', pendingCount: 0, deadCount: 0, unsyncedCount: 0 }) }));
vi.mock('../../../../core/services/SyncService', () => ({ SyncService: { syncPending: vi.fn(), getDeadCount: vi.fn().mockResolvedValue(0) } }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ getOversizedRecordCount: vi.fn().mockResolvedValue(0) }));
vi.mock('../../../../core/storage/storagePersistence', () => ({ getStoragePersistenceStatus: vi.fn().mockResolvedValue(null), requestPersistentStorage: vi.fn() }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: h.showToast }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => vi.fn() }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { SyncSettingsSection } from '../SyncSettingsSection';
import { setCloudSyncEnabled } from '../../../../core/sync/cloudSyncEnabled';

describe('отметка «данные ИИ стёрты» не прочиталась при ручной выгрузке', () => {
  it('тост «нужна сеть», не общий сбой', async () => {
    setCloudSyncEnabled('u-wm', true);
    const onSync = vi.fn().mockRejectedValue(new Error('AI_WIPE_MARK_UNKNOWN'));
    render(<SyncSettingsSection userId="u-wm" onSyncDerivedData={onSync} />);
    fireEvent.click(await screen.findByTestId('sync-derived-data-btn'));
    await waitFor(() => expect(h.showToast).toHaveBeenCalledWith('ai_error_offline', 'error'));
    expect(h.showToast).not.toHaveBeenCalledWith('error_generic_action', 'error');
  });
});
