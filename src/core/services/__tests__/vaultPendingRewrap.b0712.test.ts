// Дейлик 07.12-2 (B, обл. 4). Синтетика.
// Н-2: смена пароля сменила вход, а запись сейфа упала — обещание «сейф перейдёт на новый»
//      держал только пароль в памяти вкладки; перезагрузка его стирала. Теперь на устройстве
//      лежит готовая обёртка (без пароля), `flushVaultPasswordPending` досылает её.
// Н-3: флаг расхождения снимают и успешная смена пароля, и восстановление кодом.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const st = vi.hoisted(() => ({ meta: null as Record<string, unknown> | null, saves: 0, failSavesFrom: Infinity, failReads: false, version: 0, afterRead: undefined as undefined | (() => void) }));

/** Другая вкладка пишет мету сразу после нашего чтения — один раз. */
function raceAfterRead() {
  const h = st.afterRead;
  st.afterRead = undefined;
  h?.();
}

vi.mock('@/core/data', () => ({
  DataProvider: {
    getProfile: vi.fn(async () => (st.meta ? { encryptionMeta: st.meta } : null)),
    getEncryptionMeta: vi.fn(async () => {
      if (st.failReads) throw new TypeError('Failed to fetch');
      const snap = st.meta ? { encryptionMeta: { ...st.meta } } : null;
      raceAfterRead();
      return snap;
    }),
    saveEncryptionMeta: vi.fn(async (_u: string, d: { encryptionMeta: Record<string, unknown> }) => {
      st.saves++;
      if (st.saves >= st.failSavesFrom) throw new TypeError('Failed to fetch');
      st.meta = d.encryptionMeta;
      st.version++;
    }),
    // Аудит 13.12 (Н-2): версия строки — счётчик записей, как xmin.
    getEncryptionMetaVersioned: vi.fn(async () => {
      if (st.failReads) throw new TypeError('Failed to fetch');
      const snap = st.meta ? { data: { encryptionMeta: { ...st.meta } }, version: String(st.version) } : null;
      raceAfterRead();
      return snap;
    }),
    saveEncryptionMetaIfVersion: vi.fn(async (_u: string, version: string, d: { encryptionMeta: Record<string, unknown> }) => {
      st.saves++;
      if (st.saves >= st.failSavesFrom) throw new TypeError('Failed to fetch');
      if (String(st.version) !== version) return false;
      st.meta = d.encryptionMeta;
      st.version++;
      return true;
    }),
  },
}));
vi.mock('@/core/services/SyncService', () => ({ SyncService: { reviveLockedTasks: vi.fn(async () => {}), syncPending: vi.fn(async () => {}) } }));
const updateUserPassword = vi.hoisted(() => vi.fn());
vi.mock('@/core/auth', async (orig) => ({
  ...(await orig<object>()),
  getCurrentUser: () => ({ uid: 'u-0712b', email: 'synthetic@example.com' }),
  signIn: async () => ({ uid: 'u-0712b', email: 'synthetic@example.com' }),
  updateUserPassword: (p: string) => updateUserPassword(p),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));

import {
  initializeEncryption, changePassword, unlockVault, recoverVaultWithCode, generateRecoveryCodeForExistingVault,
  VaultPasswordPendingError, WrongPasswordError,
} from '@/core/services/EncryptionService';
import { flushVaultPasswordPending } from '@/core/services/vaultPendingFlush';
import { clearPendingLoginPassword } from '@/core/crypto/pendingLoginPassword';
import { useEncryptionStore } from '@/core/crypto/useEncryptionStore';
import { STORAGE_KEYS } from '@/shared/constants/storageKeys';
import { isVaultUnlocked } from '@/core/crypto/encrypt';
import { AuthService } from '@/features/auth/services/AuthService';

const U = 'u-0712b';
const OLD = 'synthetic-old-pass';
const NEW = 'synthetic-new-pass';
const FLAG = STORAGE_KEYS.VAULT_AUTO_UNLOCK_FAILED(U);
const REC = STORAGE_KEYS.VAULT_PENDING_REWRAP(U);
let CODE = '';

/** Смена пароля: вход сменён, запись сейфа упала; затем перезагрузка вкладки. */
async function failedChangeThenReload() {
  st.failSavesFrom = st.saves + 1;
  await expect(changePassword(U, OLD, NEW)).rejects.toBeInstanceOf(VaultPasswordPendingError);
  st.failSavesFrom = Infinity;
  clearPendingLoginPassword();              // память вкладки пуста, storage — нет
  useEncryptionStore.getState().lockVault();
}

beforeEach(async () => {
  st.meta = null; st.saves = 0; st.failSavesFrom = Infinity; st.failReads = false; st.version = 0; st.afterRead = undefined;
  sessionStorage.clear(); localStorage.clear();
  clearPendingLoginPassword();
  updateUserPassword.mockReset().mockResolvedValue(undefined);
  useEncryptionStore.getState().profileLoaded[U] = true;
  ({ recoveryCode: CODE } = await initializeEncryption(U, OLD));
  useEncryptionStore.getState().lockVault();
});

describe('Н-2: недошедшая смена пароля сейфа досылается после перезагрузки', () => {
  it('досылка переводит сейф на новый пароль, код восстановления цел, флаг и запись сняты', async () => {
    const recoveryBefore = st.meta!.recoveryWrappedDataKey;
    await failedChangeThenReload();
    expect(localStorage.getItem(REC)).not.toContain(NEW);   // пароля на устройстве нет
    expect(await flushVaultPasswordPending(U)).toBe(true);
    await expect(unlockVault(U, OLD)).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(unlockVault(U, NEW)).resolves.toBeUndefined();
    expect(st.meta!.recoveryWrappedDataKey).toBe(recoveryBefore);
    expect(localStorage.getItem(REC)).toBeNull();
    expect(sessionStorage.getItem(FLAG)).toBeNull();
  }, 60_000);

  it('сбой чтения меты — запись остаётся, следующая попытка досылает', async () => {
    await failedChangeThenReload();
    st.failReads = true;
    expect(await flushVaultPasswordPending(U)).toBe(false);
    expect(localStorage.getItem(REC)).not.toBeNull();
    st.failReads = false;
    expect(await flushVaultPasswordPending(U)).toBe(true);
    await expect(unlockVault(U, NEW)).resolves.toBeUndefined();
  }, 60_000);

  it('мету уже переписали (восстановление кодом в другой вкладке) — досылка её не затирает', async () => {
    await failedChangeThenReload();
    const other = 'synthetic-other-pass';
    localStorage.setItem('keep', localStorage.getItem(REC)!);
    await recoverVaultWithCode(U, CODE, other);  // снимает запись в этой вкладке —
    localStorage.setItem(REC, localStorage.getItem('keep')!);  // эмулируем чужую вкладку
    useEncryptionStore.getState().lockVault();
    expect(await flushVaultPasswordPending(U)).toBe(false);
    expect(localStorage.getItem(REC)).toBeNull();
    await expect(unlockVault(U, other)).resolves.toBeUndefined();
  }, 60_000);
});

describe('ревью: входы досылки и сбой до записи', () => {
  it('вход новым паролем после перезагрузки: сначала досылка — сейф открыт, подсказки «прежний пароль» нет', async () => {
    await failedChangeThenReload();
    sessionStorage.clear();                    // новая вкладка
    await AuthService.signInWithEmail('synthetic@example.com', NEW);
    expect(isVaultUnlocked()).toBe(true);
    expect(sessionStorage.getItem(FLAG)).toBeNull();
    expect(localStorage.getItem(REC)).toBeNull();
  }, 60_000);

  it('обёртка не построилась после смены входа — это расхождение, а не голая ошибка', async () => {
    const spy = vi.spyOn(crypto.subtle, 'wrapKey').mockRejectedValueOnce(new Error('synthetic wrap failure'));
    await expect(changePassword(U, OLD, NEW)).rejects.toBeInstanceOf(VaultPasswordPendingError);
    spy.mockRestore();
    expect(updateUserPassword).toHaveBeenCalledWith(NEW);
    expect(sessionStorage.getItem(FLAG)).toBe('1');
    useEncryptionStore.getState().lockVault();
    await unlockVault(U, OLD);                 // D-28 в этой вкладке сводит пароли
    useEncryptionStore.getState().lockVault();
    await expect(unlockVault(U, NEW)).resolves.toBeUndefined();
  }, 60_000);
});

describe('Н-3: флаг «сейф на прежнем пароле» после сведения паролей', () => {
  it('смена пароля прошла целиком — флаг и старая запись сняты', async () => {
    sessionStorage.setItem(FLAG, '1');
    localStorage.setItem(REC, '{}');
    await changePassword(U, OLD, NEW);
    expect(sessionStorage.getItem(FLAG)).toBeNull();
    expect(localStorage.getItem(REC)).toBeNull();
  }, 60_000);

  it('восстановление кодом сменило и сейф, и вход — флаг снят', async () => {
    sessionStorage.setItem(FLAG, '1');
    await recoverVaultWithCode(U, CODE, NEW);
    expect(updateUserPassword).toHaveBeenCalledWith(NEW);
    expect(sessionStorage.getItem(FLAG)).toBeNull();
  }, 60_000);
});

// Аудит 13.12 (правило 5, Н-2): чтение меты и запись — не одно действие. Другая вкладка
// пишет мету между ними; запись по старому снимку стирала её правку. Теперь запись
// идёт условием по версии строки и при расхождении перечитывает.
// Мутация: вернуть безусловную запись (saveEncryptionMeta по снимку) → оба красные.
describe('аудит 13.12 Н-2: мету переписали между чтением и записью', () => {
  it('досылка смены пароля не стирает код восстановления, выданный другой вкладкой', async () => {
    await failedChangeThenReload();
    st.afterRead = () => {
      st.meta = { ...st.meta!, recoveryWrappedDataKey: 'other-tab-recovery', recoverySalt: 'other-tab-salt' };
      st.version++;
    };
    expect(await flushVaultPasswordPending(U)).toBe(true);
    expect(st.meta!.recoveryWrappedDataKey).toBe('other-tab-recovery');
    expect(st.meta!.recoverySalt).toBe('other-tab-salt');
    await expect(unlockVault(U, NEW)).resolves.toBeUndefined();
  }, 60_000);

  it('новый код восстановления не возвращает прежнюю обёртку пароля', async () => {
    await unlockVault(U, OLD);
    st.afterRead = () => {
      st.meta = { ...st.meta!, salt: 'other-tab-salt', wrappedDataKey: 'other-tab-wrap' };
      st.version++;
    };
    await generateRecoveryCodeForExistingVault(U, OLD);
    expect(st.meta!.wrappedDataKey).toBe('other-tab-wrap');
    expect(st.meta!.salt).toBe('other-tab-salt');
    expect(st.meta!.recoveryWrappedDataKey).toBeTruthy();
  }, 60_000);

  // Аудит 15.12 (Н-3): сейф пересоздан, пока делался код (другая проверка ключа), —
  // код к старому ключу данных не записывается: он не открыл бы сейф.
  it('сейф пересоздан во время выдачи кода — отказ, мета не тронута', async () => {
    await unlockVault(U, OLD);
    st.afterRead = () => {
      st.meta = { ...st.meta!, verification: 'other-vault-verification', recoveryWrappedDataKey: 'other-vault-recovery' };
      st.version++;
    };
    await expect(generateRecoveryCodeForExistingVault(U, OLD)).rejects.toThrow('Vault changed');
    expect(st.meta!.recoveryWrappedDataKey).toBe('other-vault-recovery');
  }, 60_000);
});
