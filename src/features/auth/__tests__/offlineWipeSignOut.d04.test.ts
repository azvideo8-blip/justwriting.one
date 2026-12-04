// Дейлик 04.12 Н-3: supabase-js при сетевом отказе /logout сам снимает локальную
// сессию, а выход со стиранием к этому моменту уже стёр устройство. «Не удалось
// выйти» о состоявшемся выходе — неправда, и извещение о стирании должно дожить
// до страницы входа. Мутация: в ветке отказа без проверки сессии (прежнее
// «всегда отказ») → красные оба случая; контроль — сессия осталась → отказ.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const USER = 'u_d04_offline';
const signOutUser = vi.hoisted(() => vi.fn());

vi.mock('../../../core/auth', () => ({
  getCurrentUser: () => ({ uid: USER, email: 'd04@example.test' }),
  getCurrentUserId: () => USER,
  signOutUser,
}));
vi.mock('../../../core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: { getState: () => ({ lockVault: vi.fn() }) },
}));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { _resetAccountReloadForTesting, takeAccountChangeNotice } from '../../../core/auth/accountReload';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  _resetAccountReloadForTesting();
  signOutUser.mockReset();
});

describe('Н-3: офлайн-выход со стиранием', () => {
  it('сессию сняли при отказе сети — выход состоялся, извещение о стирании остаётся', async () => {
    signOutUser.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { AuthService } = await import('../services/AuthService');
    await expect(AuthService.signOut({ clearLocalData: true, force: true }), '«Не удалось выйти» о состоявшемся выходе').resolves.toBeUndefined();
    expect(takeAccountChangeNotice()).toBe('signed_out_wiped');
  });

  it('КОНТРОЛЬ: сессия на устройстве осталась — выход не состоялся, извещения нет', async () => {
    signOutUser.mockImplementationOnce(async () => {
      localStorage.setItem('sb-d04-auth-token', JSON.stringify({ user: { id: USER } }));
      throw new TypeError('Failed to fetch');
    });
    const { AuthService } = await import('../services/AuthService');
    await expect(AuthService.signOut({ clearLocalData: true, force: true })).rejects.toThrow('Failed to fetch');
    expect(takeAccountChangeNotice()).toBeNull();
  });
});
