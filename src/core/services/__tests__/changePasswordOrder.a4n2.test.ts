// Аудит 03.12, область 4, Н-2 (мутация — вернуть порядок «сейф, потом вход» — красный): смена пароля — сейф переворачивается первым, вход
// вторым; при обрыве сети между ними откат сейфа (EncryptionService.ts:436) падает
// тем же обрывом. Человеку — «не удалось», а сейф уже на новом пароле, вход — на старом.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const st = vi.hoisted(() => ({ meta: null as Record<string, unknown> | null, saves: 0, failSavesFrom: Infinity }));

vi.mock('@/core/data', () => ({
  DataProvider: {
    getEncryptionMeta: vi.fn(async () => (st.meta ? { encryptionMeta: st.meta } : null)),
    saveEncryptionMeta: vi.fn(async (_u: string, d: { encryptionMeta: Record<string, unknown> }) => {
      st.saves++;
      if (st.saves >= st.failSavesFrom) throw new TypeError('Failed to fetch');
      st.meta = d.encryptionMeta;
    }),
  },
}));
vi.mock('@/core/services/SyncService', () => ({ SyncService: { reviveLockedTasks: vi.fn(async () => {}), syncPending: vi.fn(async () => {}) } }));
const updateUserPassword = vi.hoisted(() => vi.fn());
vi.mock('@/core/auth', async (orig) => ({
  ...(await orig<object>()),
  getCurrentUser: () => ({ uid: 'u-a4', email: 'synthetic@example.com' }),
  updateUserPassword: (p: string) => updateUserPassword(p),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { initializeEncryption, changePassword, unlockVault, WrongPasswordError, VaultPasswordPendingError } from '@/core/services/EncryptionService';
import { useEncryptionStore } from '@/core/crypto/useEncryptionStore';

const OLD = 'Synthetic-old-111';
const NEW = 'Synthetic-new-222';

beforeEach(async () => {
  st.meta = null; st.saves = 0; st.failSavesFrom = Infinity;
  useEncryptionStore.getState().profileLoaded['u-a4'] = true;
  await initializeEncryption('u-a4', OLD);
  useEncryptionStore.getState().lockVault();
});

describe('Н-2: смена пароля при обрыве сети', () => {
  it('отказ смены пароля входа → сейф открывается прежним паролем (как и вход)', async () => {
    // Сеть легла после первой записи меты: смена входа и откат сейфа падают оба.
    st.failSavesFrom = st.saves + 2;
    updateUserPassword.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(changePassword('u-a4', OLD, NEW)).rejects.toBeTruthy();
    useEncryptionStore.getState().lockVault();
    // Человеку сказали «не удалось» — вход остался на OLD. Сейф обязан открываться OLD.
    let err: unknown = null;
    try { await unlockVault('u-a4', OLD); } catch (e) { err = e; }
    expect(err instanceof WrongPasswordError ? 'сейф только на новом пароле' : err).toBeNull();
  }, 60_000);

  it('контроль: отказ входа без обрыва — откат удался, сейф на прежнем', async () => {
    updateUserPassword.mockRejectedValue(Object.assign(new Error('weak'), { code: 'weak_password' }));
    await expect(changePassword('u-a4', OLD, NEW)).rejects.toMatchObject({ code: 'weak_password' });
    useEncryptionStore.getState().lockVault();
    await expect(unlockVault('u-a4', OLD)).resolves.toBeUndefined();
  }, 60_000);

  it('опечатка в текущем пароле — вход не меняется', async () => {
    updateUserPassword.mockReset().mockResolvedValue(undefined);
    await expect(changePassword('u-a4', 'Synthetic-typo-000', NEW)).rejects.toBeInstanceOf(WrongPasswordError);
    expect(updateUserPassword).not.toHaveBeenCalled();
  }, 60_000);

  it('вход сменён, сейф не записался — названо, сейф прежним паролем, разблокировка сводит к новому', async () => {
    updateUserPassword.mockReset().mockResolvedValue(undefined);
    st.failSavesFrom = st.saves + 1;
    await expect(changePassword('u-a4', OLD, NEW)).rejects.toBeInstanceOf(VaultPasswordPendingError);
    st.failSavesFrom = Infinity;
    useEncryptionStore.getState().lockVault();
    await expect(unlockVault('u-a4', OLD)).resolves.toBeUndefined(); // D-28: перешифровка паролем входа
    useEncryptionStore.getState().lockVault();
    await expect(unlockVault('u-a4', NEW)).resolves.toBeUndefined();
  }, 60_000);

  // Аудит 03.12 обл. 4, подозрения 1–2 (D-28): пароль входа сгорал до успеха сведения,
  // а флаг расхождения снимало окно при любой разблокировке.
  // Мутации: не возвращать пароль при отказе сведения — красный второй; не снимать флаг
  // в unlockVault — красный первый.
  it('сведение удалось — флаг расхождения снят', async () => {
    const { setPendingLoginPassword } = await import('@/core/crypto/pendingLoginPassword');
    sessionStorage.setItem('vault_auto_unlock_failed_u-a4', '1');
    setPendingLoginPassword('u-a4', NEW);
    await unlockVault('u-a4', OLD);
    expect(sessionStorage.getItem('vault_auto_unlock_failed_u-a4')).toBeNull();
  }, 60_000);

  it('сведение не удалось — флаг остаётся, пароль входа возвращён для повтора', async () => {
    const { setPendingLoginPassword, takePendingLoginPassword } = await import('@/core/crypto/pendingLoginPassword');
    sessionStorage.setItem('vault_auto_unlock_failed_u-a4', '1');
    setPendingLoginPassword('u-a4', NEW);
    st.failSavesFrom = st.saves + 1;
    await unlockVault('u-a4', OLD);
    st.failSavesFrom = Infinity;
    expect(sessionStorage.getItem('vault_auto_unlock_failed_u-a4')).toBe('1');
    expect(takePendingLoginPassword('u-a4')).toBe(NEW);
  }, 60_000);
});
