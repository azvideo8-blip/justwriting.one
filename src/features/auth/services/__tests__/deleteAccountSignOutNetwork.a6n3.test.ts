// Мутация: вернуть проброс отказа signOutUser при удалении аккаунта — красный.
// Аудит 2026-12-03, область 6, Н-3. Сервер аккаунт удалил (callAi ок), данные
// устройства стёрты, а последний шаг — выход у GoTrue (AuthService.ts:202
// signOutUser) — упал на сети. supabase-js в этом случае сам снимает локальную
// сессию (GoTrueClient: removeCurrentSession → return { error }), signOutUser
// бросает (supabaseAuthProvider.ts:326), signOut снимает «Аккаунт удалён»
// (AuthService.ts:205 takeAccountChangeNotice) и пробрасывает сетевую ошибку →
// AccountDeleteSection.tsx:70 показывает «Не удалось удалить аккаунт».
// Человек видит отказ необратимого действия, которое состоялось.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { takeAccountChangeNotice } from '../../../../core/auth/accountReload';

const USER = 'u_a6n3_delete_net';
const mockGetCurrentUser = vi.fn();
const mockReauthenticate = vi.fn();
const mockCallAi = vi.fn();
const mockSignOutUser = vi.fn();

vi.mock('../../../../core/auth', () => ({
  getCurrentUser: () => mockGetCurrentUser(),
  getCurrentUserId: () => mockGetCurrentUser()?.uid ?? null,
  reauthenticate: (...a: unknown[]) => mockReauthenticate(...a),
  signOutUser: (...a: unknown[]) => mockSignOutUser(...a),
}));
vi.mock('../../../../core/ai/callAi', () => ({ callAi: (...a: unknown[]) => mockCallAi(...a) }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockGetCurrentUser.mockReturnValue({ uid: USER, email: 'a6n3@example.test' });
  mockReauthenticate.mockResolvedValue(undefined);
  mockCallAi.mockResolvedValue({ success: true });
  mockSignOutUser.mockRejectedValue(new TypeError('Failed to fetch'));
});

describe('А6-Н3: удаление прошло, а выход у GoTrue упал на сети', () => {
  it('человеку не сообщается «не удалось удалить»: ошибка — не голая сетевая, «Аккаунт удалён» не снят', async () => {
    const { AuthService } = await import('../AuthService');
    let thrown: unknown = null;
    try { await AuthService.deleteAccount('pw'); } catch (e) { thrown = e; }

    // AccountDeleteSection.tsx:58-70: всё, что не REAUTH_FAILED и не
    // LocalWipeFailedError, показывается как «Не удалось удалить аккаунт».
    const shownAsFailure = thrown instanceof Error
      && thrown.message !== 'REAUTH_FAILED'
      && thrown.name !== 'LocalWipeFailedError' && thrown.message !== 'LOCAL_WIPE_FAILED';
    expect(mockCallAi).toHaveBeenCalledWith('deleteAccount', {});
    expect(shownAsFailure).toBe(false);
    expect(takeAccountChangeNotice()).toBe('account_deleted');
  });
});
