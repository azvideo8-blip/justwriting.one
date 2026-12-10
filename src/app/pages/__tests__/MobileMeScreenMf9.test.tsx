// MR-5 → MF-9 → меню 10.12 (вариант А): шестерни в шапке «Профиля» нет; строка
// «Настройки» в группе «Приложение» — единственный вход в настройки приложения;
// язык и «Выйти» живут только в настройках (там же — подтверждение выхода).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MobileMeScreen } from '../MobileMeScreen';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../../../core/settings/SettingsContext', () => ({ useSettings: () => ({ openSettings }) }));
vi.mock('../../../features/profile/hooks/useProfileStats', () => ({
  useProfileStats: () => ({ status: 'empty' }),
  EMPTY_PROFILE_STATS: { sessions: [], kpiStats: {} },
}));
vi.mock('../../../features/profile/components/ProfileHero', () => ({ ProfileHero: () => null }));
vi.mock('../../../features/profile/components/KPIStrip', () => ({ KPIStrip: () => null }));
vi.mock('../../../features/profile/components/StreakRibbon', () => ({ StreakRibbon: () => null }));
vi.mock('../../../features/profile/components/Heatmap', () => ({ Heatmap: () => null }));
vi.mock('../../../features/profile/components/HourRhythm', () => ({ HourRhythm: () => null }));
vi.mock('../../../features/profile/components/Achievements', () => ({ Achievements: () => null }));
vi.mock('../../../features/profile/components/MoodTrend', () => ({ MoodTrend: () => null }));
vi.mock('../../../core/sync/useSyncStatus', () => ({ useSyncStatus: () => ({ status: 'synced', pendingCount: 0, aiStorePendingCount: 0, aiStoreDeadCount: 0 }) }));
vi.mock('../../../shared/activity/useActivityLogStore', () => ({
  useActivityLogStore: (cb: (s: { entries: unknown[]; setPanelOpen: (v: boolean) => void }) => unknown) =>
    cb({ entries: [], setPanelOpen: vi.fn() }),
}));
vi.mock('../../../core/crypto/useEncryptionStore', () => ({
  // Сейф включён (аудит 03.12 обл. 8 Н-3: строка «заперт» — только у включённого).
  useEncryptionStore: Object.assign((cb: (s: Record<string, unknown>) => unknown) => cb({ isVaultUnlocked: true, encryptionEnabled: new Proxy({}, { get: () => true }) }), { getState: () => ({ getEncryptionEnabled: () => true }) }),
}));
const admin = vi.hoisted(() => ({ on: false }));
vi.mock('../../../features/auth/hooks/useAdminStatus', () => ({ useAdminStatus: () => ({ isAdmin: admin.on }) }));
const layout = vi.hoisted(() => ({ mode: 'mobile' as 'mobile' | 'desktop' }));
vi.mock('../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: layout.mode, setLayoutMode: vi.fn() }) }));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru', setLanguage: vi.fn() }) }));

function renderScreen(user: { uid: string; email: string } | null = null) {
  return render(
    <MemoryRouter>
      <MobileMeScreen user={user as never} profile={null} />
    </MemoryRouter>,
  );
}

describe('MF-9 / меню 10.12: один вход в настройки, язык и выход — там', () => {
  beforeEach(() => { navigate.mockClear(); openSettings.mockClear(); layout.mode = 'mobile'; admin.on = false; });

  // Мутация: onTap строки → openSettings() — красный.
  it('«Настройки» в группе «Приложение» → /settings, без панели редактора', () => {
    renderScreen({ uid: 'u1', email: 'u1@example.test' });
    const app = screen.getByText('me_group_app').closest('section')!;
    fireEvent.click(within(app).getByRole('button', { name: /settings_title/ }));
    expect(navigate).toHaveBeenCalledWith('/settings');
    expect(openSettings).not.toHaveBeenCalled();
  });

  // Мутация: вернуть «Настройки» строкой в «Состояние» или второй вход — красный (ровно один).
  it('вход в /settings без якоря — один на экране', () => {
    renderScreen({ uid: 'u1', email: 'u1@example.test' });
    expect(screen.getAllByRole('button', { name: /settings_title/ })).toHaveLength(1);
  });

  it('no gear button in the profile header', () => {
    renderScreen();
    expect(screen.queryByRole('button', { name: /nav_settings/ })).toBeNull();
  });

  // Мутация: вернуть MeAccountSection — красный.
  it('в «Профиле» нет ни языка, ни «Выйти», ни «Войти»-строки', () => {
    for (const user of [{ uid: 'u1', email: 'u1@example.test' }, null]) {
      const { unmount } = renderScreen(user);
      expect(screen.queryByTestId('language-switch')).toBeNull();
      expect(screen.queryByRole('button', { name: /me_sign_out|nav_logout/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /nav_login/ })).toBeNull();
      unmount();
    }
  });

  it('не админу «Диагностики» нет', () => {
    renderScreen({ uid: 'u1', email: 'u1@example.test' });
    expect(screen.queryByText('admin_tab_diagnostics')).toBeNull();
  });

  it('админ: «Диагностика» в «Приложении», не в «Состоянии»', () => {
    admin.on = true;
    renderScreen({ uid: 'u1', email: 'u1@example.test' });
    const state = screen.getByText('me_group_state').closest('section')!;
    const app = screen.getByText('me_group_app').closest('section')!;
    expect(within(state).queryByText('admin_tab_diagnostics')).toBeNull();
    fireEvent.click(within(app).getByText('admin_tab_diagnostics'));
    expect(navigate).toHaveBeenCalledWith('/diagnostics');
  });

  it('переключателя «Статистика / Аккаунт» больше нет', () => {
    renderScreen();
    expect(screen.queryByRole('button', { name: /me_tab_account/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /me_tab_stats/ })).toBeNull();
  });
});
