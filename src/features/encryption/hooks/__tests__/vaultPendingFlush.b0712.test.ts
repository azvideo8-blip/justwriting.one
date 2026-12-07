// Дейлик 07.12-2 Н-2: досылку недошедшей смены пароля сейфа запускает приложение само —
// при старте, при возврате сети и во вкладку. Мутации: снять досылку на старте; снять
// слушатель visibilitychange — красный.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const auth = { user: { uid: 'u_b0712_hook' }, profile: null, refreshProfile: async () => {} };
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => auth }));
vi.mock('../../../../core/services/EncryptionMetaService', () => ({
  hasEncryptionMeta: async () => true,
  getEncryptionMeta: async () => null,
}));
vi.mock('../../../../core/services/LegacyKeyMigration', () => ({ hasLegacyEncryption: () => false }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
const flush = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../../../../core/services/EncryptionService', () => ({ flushVaultPasswordPending: flush }));

import { STORAGE_KEYS } from '../../../../shared/constants/storageKeys';
import { useEncryptionSetup } from '../useEncryptionSetup';

describe('досылка обёртки сейфа', () => {
  it('при старте и при возврате сети — только если запись есть', async () => {
    const hook = renderHook(() => useEncryptionSetup());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(flush).not.toHaveBeenCalled();
    hook.unmount();

    localStorage.setItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(auth.user.uid), '{"x":1}');
    const hook2 = renderHook(() => useEncryptionSetup());
    await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(flush).toHaveBeenCalledTimes(2));
    // сбой сервера при живой сети: online не придёт — досылает возврат во вкладку
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(flush).toHaveBeenCalledTimes(3));
    expect(flush).toHaveBeenCalledWith(auth.user.uid);
    hook2.unmount();
  });
});
