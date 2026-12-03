// Мутация: убрать clearLog из signOut — красный.
// Аудит 2026-12-03, область 6, Н-4. Журнал активности `activity_log_v1`
// (useActivityLogStore.ts:38) — один на браузер, записи не помечены аккаунтом,
// обычный выход (AuthService.signOut без clearLocalData) его не трогает, а
// подметание по аккаунту (accountScopedKeys.ts:256) идёт только при «стереть всё».
// Следующий человек, вошедший в этом браузере, открывает журнал (AppShell.tsx:245
// → ActivityLogBadge) и видит записи предыдущего: что, когда и с какими сбоями
// синхронизировалось, вместе с контекстом; «Скопировать журнал» отдаёт их ему.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const A = 'u_a6n4_person_a';
const mockGetCurrentUser = vi.fn();
vi.mock('../../../../core/auth', () => ({
  getCurrentUser: () => mockGetCurrentUser(),
  getCurrentUserId: () => mockGetCurrentUser()?.uid ?? null,
  reauthenticate: vi.fn(),
  signOutUser: vi.fn(async () => {}),
}));

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  mockGetCurrentUser.mockReturnValue({ uid: A, email: 'a6n4@example.test' });
});

describe('А6-Н4: журнал активности переживает смену человека в браузере', () => {
  it('после обычного выхода A следующая страница (вход B) не показывает записи A', async () => {
    const { useActivityLogStore } = await import('../../../../shared/activity/useActivityLogStore');
    useActivityLogStore.getState().addActivity(
      'activity_ai_record_oversized',
      { action: 'localStoreSync_oversized', store: 'aiDialogues', bytes: 2_500_000, kb: 2441 },
      'warning', 'sync',
    );
    const { AuthService } = await import('../AuthService');
    await AuthService.signOut();

    // Выход перезагружает страницу (accountReload.ts) — новая страница грузит журнал заново.
    mockGetCurrentUser.mockReturnValue({ uid: 'u_a6n4_person_b', email: 'b@example.test' });
    vi.resetModules();
    const fresh = await import('../../../../shared/activity/useActivityLogStore');
    const seenByB = fresh.useActivityLogStore.getState().entries;
    expect(seenByB.filter(e => e.context?.action === 'localStoreSync_oversized')).toHaveLength(0);
  });
});
