// Дейлик 08.12 A44. Синтетика (MARKER_DAILY_A44).
// Досылка обёртки сверяет только мету сейфа (`basedOn`), но не то, что пароль входа всё ещё
// тот, под который обёртка построена. Сценарий: смена OLD→NEW, вход сменился, сейф нет;
// человек сбрасывает пароль по почте (NEW2) и входит NEW2 на этом устройстве.
// signInWithEmail знает пароль, но досылает обёртку под NEW — сейф уходит с OLD на NEW,
// пароль, от которого человек только что отказался (сброс — обычно «забыл NEW»).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const st = vi.hoisted(() => ({ meta: null as Record<string, unknown> | null, saves: 0, failSavesFrom: Infinity }));

vi.mock('@/core/data', () => ({
  DataProvider: {
    getProfile: vi.fn(async () => (st.meta ? { encryptionMeta: st.meta } : null)),
    getEncryptionMeta: vi.fn(async () => (st.meta ? { encryptionMeta: st.meta } : null)),
    saveEncryptionMeta: vi.fn(async (_u: string, d: { encryptionMeta: Record<string, unknown> }) => {
      st.saves++;
      if (st.saves >= st.failSavesFrom) throw new TypeError('Failed to fetch');
      st.meta = d.encryptionMeta;
    }),
  },
}));
vi.mock('@/core/services/SyncService', () => ({ SyncService: { reviveLockedTasks: vi.fn(async () => {}), syncPending: vi.fn(async () => {}) } }));
vi.mock('@/core/auth', async (orig) => ({
  ...(await orig<object>()),
  getCurrentUser: () => ({ uid: 'u-a44', email: 'marker-daily-a44@example.com' }),
  signIn: async () => ({ uid: 'u-a44', email: 'marker-daily-a44@example.com' }),
  updateUserPassword: vi.fn(async () => {}),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { initializeEncryption, changePassword, unlockVault, VaultPasswordPendingError } from '@/core/services/EncryptionService';
import { clearPendingLoginPassword } from '@/core/crypto/pendingLoginPassword';
import { useEncryptionStore } from '@/core/crypto/useEncryptionStore';
import { AuthService } from '@/features/auth/services/AuthService';

const U = 'u-a44';
const OLD = 'MARKER_DAILY_A44_old';
const NEW = 'MARKER_DAILY_A44_new';
const NEW2 = 'MARKER_DAILY_A44_reset';

beforeEach(async () => {
  st.meta = null; st.saves = 0; st.failSavesFrom = Infinity;
  sessionStorage.clear(); localStorage.clear(); clearPendingLoginPassword();
  useEncryptionStore.getState().profileLoaded[U] = true;
  await initializeEncryption(U, OLD);
  useEncryptionStore.getState().lockVault();
});

describe('A44: досылка после сброса пароля по почте', () => {
  it('вход паролем NEW2 не переводит сейф на брошенный NEW (сейф остаётся на OLD — D-28 сведёт)', async () => {
    st.failSavesFrom = st.saves + 1;
    await expect(changePassword(U, OLD, NEW)).rejects.toBeInstanceOf(VaultPasswordPendingError);
    st.failSavesFrom = Infinity;
    clearPendingLoginPassword(); useEncryptionStore.getState().lockVault();
    sessionStorage.clear();
    // сброс по почте (NEW2) прошёл на сервере входа; мета сейфа не тронута
    // jsdom: DOMException из node webcrypto не instanceof jsdom-DOMException — неверный пароль
    // в unlockVaultFromProfile всплывает исключением (артефакт среды); досылка уже прошла до него.
    await AuthService.signInWithEmail('marker-daily-a44@example.com', NEW2).catch(() => {});
    useEncryptionStore.getState().lockVault();
    clearPendingLoginPassword();
    // До 0.11.44: сейф на OLD. Сейчас: сейф на NEW — пароль, которого нет ни у входа, ни в подсказке.
    await expect(unlockVault(U, OLD)).resolves.toBeUndefined();
  }, 60_000);
});
