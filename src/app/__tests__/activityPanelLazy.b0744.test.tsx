import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppShell } from '../AppShell';
import { useActivityLogStore } from '../../shared/activity/useActivityLogStore';

// 0.11.44: панель журнала активности пришла по требованию (бюджет стартового куска).
// Открытие из Sidebar/BottomNav (`panelOpen`) по-прежнему показывает панель.
// Мутация: снять рендер по `activityPanelOpen` (оставить `null`) — красный.
// Ленивость держит храповик bootChunkGraph.n2 (`app/ActivityLogBadge.tsx`).


vi.mock('../../features/auth/hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ user: { uid: 'u_zen' }, isGuest: false }) }));
vi.mock('../../features/auth/hooks/useAdminStatus', () => ({ useAdminStatus: () => ({ isAdmin: false }) }));
vi.mock('../../features/auth/contexts/LoginModalContext', () => ({ useLoginModal: () => ({ loginModalOpen: false }) }));
vi.mock('../../core/settings/SettingsContext', () => ({ useSettings: () => ({ openSettings: vi.fn() }) }));
vi.mock('../../core/settings/WritingSettingsContext', () => ({
  useWritingSettings: () => ({ isZenActive: false, zenModeEnabled: true, silenceMode: false }),
}));
vi.mock('../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'desktop' }) }));
vi.mock('../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
vi.mock('../../core/sync/useSyncStatus', () => ({ useSyncStatus: () => ({ status: 'synced', pendingCount: 0 }) }));
vi.mock('../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../features/encryption/hooks/useEncryptionSetup', () => ({ useEncryptionSetup: () => ({ mode: 'none', check: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('../../core/sync/useEmptyDeviceDetection', () => ({ useEmptyDeviceDetection: () => ({ shouldPrompt: false, localCount: 0, cloudCount: 0, dismiss: vi.fn() }) }));
vi.mock('../../features/auth/hooks/useOtherUserDetection', () => ({ useOtherUserDetection: () => ({ hasOtherData: false, dismiss: vi.fn(), clear: vi.fn() }) }));
vi.mock('../../shared/hooks/useMobileLayoutAccess', () => ({ useMobileLayoutAccess: () => false }));
vi.mock('../AppRoutes', () => ({ AppRoutes: () => null }));
vi.mock('../ActivityLogBadge', () => ({ ActivityLogBadge: () => <div data-testid="activity-panel" /> }));
vi.mock('../../features/navigation/components/Sidebar', () => ({ Sidebar: () => null }));
vi.mock('../../features/navigation/components/BottomNav', () => ({ BottomNav: () => <div data-testid="bottom-nav" /> }));
vi.mock('../../features/writing/components/ConnectionStatusBanner', () => ({ ConnectionStatusBanner: () => null }));
vi.mock('../../core/theme/ThemeBackground', () => ({ ThemeBackground: () => null }));
vi.mock('../../features/auth/components/LoginModalOverlay', () => ({ LoginModalOverlay: () => null }));
vi.mock('../../features/encryption/components/RecoveryCodeGate', () => ({ RecoveryCodeGate: () => null }));
vi.mock('../../features/auth/components/GuestMigrationGate', () => ({ GuestMigrationGate: () => null }));
vi.mock('../../shared/components/ConfirmDialog', () => ({ ConfirmDialogRenderer: () => null, useConfirmDialog: () => ({ confirm: async () => true }) }));

describe('панель журнала активности — по требованию', () => {
  it('закрыта — панели нет; открыли — панель приходит', async () => {
    render(<MemoryRouter initialEntries={['/']}><AppShell /></MemoryRouter>);
    expect(screen.queryByTestId('activity-panel')).toBeNull();
    act(() => { useActivityLogStore.getState().setPanelOpen(true); });
    expect(await screen.findByTestId('activity-panel')).toBeTruthy();
    act(() => { useActivityLogStore.getState().setPanelOpen(false); });
  });
});
