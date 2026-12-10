// Аудит 03.12, область 8, Н-3 (мутация — строка сейфа без проверки «включён» — красный): строка «Сейф — заперт» с точкой-предупреждением
// у гостя и у аккаунта без сейфа (MobileMeScreen.tsx:52, :67 — читает только
// isVaultUnlocked). Точка поднимает строку первой (:76) и тянет в /settings#security.
// Мутация, которая красит в зелёный: строку сейфа (или её точку) показывать только
// при getEncryptionEnabled(uid) — как isVaultLocked() в cryptoHelpers.ts:18-20.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MobileMeScreen } from '../MobileMeScreen';

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});
vi.mock('../../../core/settings/SettingsContext', () => ({ useSettings: () => ({ openSettings: vi.fn() }) }));
vi.mock('../../../features/profile/hooks/useProfileStats', () => ({
  useProfileStats: () => ({ status: 'empty' }),
  EMPTY_PROFILE_STATS: { sessions: [], kpiStats: {} },
}));
for (const name of ['ProfileHero', 'KPIStrip', 'StreakRibbon', 'Heatmap', 'HourRhythm', 'Achievements', 'MoodTrend']) {
  vi.mock(`../../../features/profile/components/${name}`, () => ({ [name]: () => null }));
}
vi.mock('../../../core/sync/useSyncStatus', () => ({
  useSyncStatus: () => ({ status: 'sync_off', pendingCount: 0, unsyncedCount: 0, aiStorePendingCount: 0, aiStoreDeadCount: 0 }),
}));
vi.mock('../../../shared/activity/useActivityLogStore', () => ({
  useActivityLogStore: (cb: (s: { entries: unknown[]; setPanelOpen: (v: boolean) => void }) => unknown) => cb({ entries: [], setPanelOpen: vi.fn() }),
}));
// Сейфа у аккаунта нет: ключа нет (isVaultUnlocked=false) и включён он не был.
vi.mock('../../../core/crypto/useEncryptionStore', () => {
  const state = { isVaultUnlocked: false, encryptionEnabled: {}, getEncryptionEnabled: () => false };
  const hook = (cb: (s: typeof state) => unknown) => cb(state);
  hook.getState = () => state;
  return { useEncryptionStore: hook };
});
vi.mock('../../../core/crypto/useVaultPasswordOutOfSync', () => ({ useVaultPasswordOutOfSync: () => false }));
vi.mock('../../../features/auth/hooks/useAdminStatus', () => ({ useAdminStatus: () => ({ isAdmin: false }) }));
vi.mock('../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'mobile', setLayoutMode: vi.fn() }) }));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../features/auth/components/SignOutConfirmModal', () => ({ SignOutConfirmModal: () => null }));
vi.mock('../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string, n: number) => `${k}:${n}`, language: 'ru', setLanguage: vi.fn() }),
}));

const vaultWarns = () => screen.queryAllByTestId('status-row-warn').filter(el => el.textContent === 'me_status_vault_locked');

describe('Н-3 (аудит 03.12): «Сейф — заперт» там, где сейфа нет', () => {
  // Меню 10.12 (вариант А): у гостя строк «Сейф» и «Синхронизация» нет вовсе — вели к
  // подсказке «войди». Мутация: снять `uid === null ? [activityRow]` — красный.
  it('гость: строк сейфа и синхронизации нет, журнал есть', () => {
    render(<MemoryRouter><MobileMeScreen user={null} profile={null} /></MemoryRouter>);
    expect(vaultWarns(), 'у гостя строка «Сейф: заперт» с точкой').toHaveLength(0);
    expect(screen.queryByText('me_status_vault')).toBeNull();
    expect(screen.queryByText('sync_indicator_label')).toBeNull();
    expect(screen.getByText('activity_log_aria')).toBeTruthy();
  });
  it('аккаунт с выключенным сейфом: то же', () => {
    render(<MemoryRouter><MobileMeScreen user={{ uid: 'u-novault', email: 'a@b.c' } as never} profile={null} /></MemoryRouter>);
    expect(vaultWarns(), 'без сейфа строка «Сейф: заперт» с точкой').toHaveLength(0);
  });
});
