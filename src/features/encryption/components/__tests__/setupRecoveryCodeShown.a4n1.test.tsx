// Аудит 03.12, область 4, Н-1 (мутация — убрать handOffRecoveryCode из handleSetup — красный): окно «Создайте сейф» из AppShell закрывается
// собственным успехом — код восстановления не показывается никогда.
// AppShell.tsx:246 монтирует окно только при mode !== 'none'; useEncryptionSetup.ts:182
// превращает 'setup' в 'none', как только сейф открыт; initializeEncryption
// (EncryptionService.ts:149) открывает сейф ДО того, как окно получит код.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createElement as h } from 'react';

const store = vi.hoisted(() => ({ meta: null as Record<string, unknown> | null }));

vi.mock('@/core/data', () => ({
  DataProvider: {
    getEncryptionMeta: vi.fn(async () => (store.meta ? { encryptionMeta: store.meta } : null)),
    saveEncryptionMeta: vi.fn(async (_uid: string, d: { encryptionMeta: Record<string, unknown> }) => { store.meta = d.encryptionMeta; }),
  },
}));
vi.mock('@/core/services/EncryptionService', async (orig) => ({
  ...(await orig<object>()),
  migrateNotesAfterSetup: vi.fn(async () => ({ encrypted: 0, total: 0, errors: 0, success: true })),
}));
vi.mock('@/shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/app/useAuthStatus', () => ({
  useAuthStatus: () => ({ user: { uid: 'user-a4' }, profile: null, refreshProfile: async () => {} }),
}));
vi.mock('@/core/auth', async (orig) => ({
  ...(await orig<object>()),
  getCurrentUser: () => ({ uid: 'user-a4', email: 'synthetic@example.com' }),
  reauthenticate: vi.fn(async () => {}),
}));

import { useEncryptionSetup } from '@/features/encryption/hooks/useEncryptionSetup';
import { EncryptionPasswordModal } from '@/features/encryption/components/EncryptionPasswordModal';
import { useEncryptionStore } from '@/core/crypto/useEncryptionStore';
import { RecoveryCodeGate } from '@/features/encryption/components/RecoveryCodeGate';

// Условие AppShell: окно — только при mode !== 'none'; RecoveryCodeGate смонтирован всегда.
function ShellLike() {
  const { mode, check, dismiss } = useEncryptionSetup();
  return h('div', null,
    h(RecoveryCodeGate),
    mode !== 'none' ? h(EncryptionPasswordModal, { mode, userId: 'user-a4', onDone: () => void check(), onClose: dismiss }) : null);
}

beforeEach(() => { store.meta = null; sessionStorage.clear(); useEncryptionStore.getState().lockVault(); });

describe('Н-1: код восстановления при создании сейфа из AppShell', () => {
  it('после «Создать» человек видит код восстановления', async () => {
    render(h(ShellLike));
    const pass = await screen.findByPlaceholderText('enc_new_password_placeholder');
    fireEvent.change(pass, { target: { value: 'Synthetic-pass-123' } });
    fireEvent.change(screen.getByPlaceholderText('enc_confirm_password'), { target: { value: 'Synthetic-pass-123' } });
    fireEvent.submit(pass.closest('form')!);
    await waitFor(() => expect(store.meta).not.toBeNull(), { timeout: 20_000 });
    await waitFor(() => expect(useEncryptionStore.getState().isVaultUnlocked).toBe(true));
    // Сейф создан, мета с recoveryWrappedDataKey записана — код существует.
    expect(store.meta!.recoveryWrappedDataKey).toBeTruthy();
    // ...и должен быть на экране.
    expect(await screen.findByText('enc_recovery_code_title', {}, { timeout: 5_000 })).toBeTruthy();
  }, 40_000);
});
