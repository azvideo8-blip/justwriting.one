// Аудит 03.12 обл. 4, подозрение 3: офлайн-старт с «запомнить устройство» — мета сейфа
// не прочиталась, режим 'none', ключ устройства не пробовался, повторной проверки при
// возврате сети не было. Мутация: снять слушатель 'online' в useEncryptionSetup — красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const auth = { user: { uid: 'u_a4_off' }, profile: { marker: 'x' }, refreshProfile: async () => {} };
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => auth }));

const net = vi.hoisted(() => ({ online: false, verification: '' }));
vi.mock('../../../../core/services/EncryptionMetaService', () => ({
  hasEncryptionMeta: async () => { if (!net.online) throw new TypeError('Failed to fetch'); return true; },
  getEncryptionMeta: async () => ({ salt: 's', wrappedDataKey: 'w', verification: net.verification, version: 2 }),
}));
vi.mock('../../../../core/services/LegacyKeyMigration', () => ({ hasLegacyEncryption: () => false }));
vi.mock('../../../../core/services/SyncService', () => ({ SyncService: { reviveLockedTasks: async () => {}, syncPending: async () => {} } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { generateDataKey, encryptContent } from '../../../../core/crypto/encrypt';
import { useEncryptionStore } from '../../../../core/crypto/useEncryptionStore';
import { saveDeviceKey, clearDeviceKey } from '../../../../core/crypto/keyVaultCache';
import { useEncryptionSetup } from '../useEncryptionSetup';

afterEach(() => { useEncryptionStore.getState().lockVault(); });

describe('офлайн-старт с запомненным ключом', () => {
  it('сеть вернулась — сейф открывается ключом устройства', async () => {
    const key = await generateDataKey();
    net.verification = await encryptContent('justwriting-verify-v1', key);
    await saveDeviceKey(auth.user.uid, key);
    const hook = renderHook(() => useEncryptionSetup());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(useEncryptionStore.getState().isVaultUnlocked).toBe(false);
    net.online = true;
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(useEncryptionStore.getState().isVaultUnlocked).toBe(true));
    hook.unmount();
  });

  // Ревью 0.11.36: мигание сети без прошлого отказа не открывает заново закрытое окно.
  // Мутация: повторять проверку на каждом online — красный.
  it('КОНТРОЛЬ: проверка прошла, окно закрыто — online его не открывает', async () => {
    net.online = true;
    await clearDeviceKey(auth.user.uid);
    const hook = renderHook(() => useEncryptionSetup());
    await waitFor(() => expect(hook.result.current.mode).toBe('unlock'));
    act(() => { hook.result.current.dismiss(); });
    expect(hook.result.current.mode).toBe('none');
    act(() => { window.dispatchEvent(new Event('online')); });
    await new Promise(r => setTimeout(r, 50));
    expect(hook.result.current.mode).toBe('none');
    hook.unmount();
  });
});
