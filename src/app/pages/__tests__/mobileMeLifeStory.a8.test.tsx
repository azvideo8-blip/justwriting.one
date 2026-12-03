// Аудит 03.12, область 8, Н-1 (мутация — убрать раздел из MobileMeScreen — красный): «История жизни» есть на десктопном профиле
// (ProfilePage.tsx:195-197, для всех), на телефоне экрана с ней нет.
// Мутация, которая красит в зелёный: отрисовать <LifeStoryTimeline /> в MobileMeScreen.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
vi.mock('../../../features/ai/components/LifeStoryTimeline', () => ({ LifeStoryTimeline: () => <div data-testid="life-story" /> }));
vi.mock('../../../core/sync/useSyncStatus', () => ({
  useSyncStatus: () => ({ status: 'synced', pendingCount: 0, unsyncedCount: 0, aiStorePendingCount: 0, aiStoreDeadCount: 0 }),
}));
vi.mock('../../../shared/activity/useActivityLogStore', () => ({
  useActivityLogStore: (cb: (s: { entries: unknown[]; setPanelOpen: (v: boolean) => void }) => unknown) => cb({ entries: [], setPanelOpen: vi.fn() }),
}));
vi.mock('../../../core/crypto/useEncryptionStore', () => ({
  // Сейф включён (аудит 03.12 обл. 8 Н-3: строка «заперт» — только у включённого).
  useEncryptionStore: Object.assign((cb: (s: Record<string, unknown>) => unknown) => cb({ isVaultUnlocked: true, encryptionEnabled: new Proxy({}, { get: () => true }) }), { getState: () => ({ getEncryptionEnabled: () => true }) }),
}));
vi.mock('../../../features/auth/hooks/useAdminStatus', () => ({ useAdminStatus: () => ({ isAdmin: false }) }));
vi.mock('../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'mobile', setLayoutMode: vi.fn() }) }));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../features/auth/components/SignOutConfirmModal', () => ({ SignOutConfirmModal: () => null }));
vi.mock('../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string, n: number) => `${k}:${n}`, language: 'ru', setLanguage: vi.fn() }),
}));

describe('Н-1 (аудит 03.12): «История жизни» на экране «Я» телефона', () => {
  it('раздел, который десктоп показывает всем, есть и на телефоне', () => {
    render(<MemoryRouter><MobileMeScreen user={{ uid: 'u1', email: 'a@b.c' } as never} profile={null} /></MemoryRouter>);
    // Свёрнут по умолчанию, как на десктопе: заголовок есть, раскрытие показывает ленту.
    fireEvent.click(screen.getByText('profile_sec_life_story'));
    expect(screen.queryByTestId('life-story'), 'LifeStoryTimeline не отрисован на /me').not.toBeNull();
  });
});
