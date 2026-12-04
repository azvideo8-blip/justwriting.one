import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EncryptionPasswordModal } from '../EncryptionPasswordModal';

// MV-4a: неверный пароль — поле пароля коротко качается (WAAPI на обёртке поля).
// Мутации:
//  (1) убрать проверку matchMedia в shakeField → при «уменьшить движение» поле качается → второй красный;
//  (2) звать shakeField и на сетевой сбой (вне ветки WrongPasswordError) → третий красный.
vi.mock('../../../../core/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../core/auth')>()),
  getCurrentUser: () => ({ uid: 'u1', email: 'user@example.com' }),
}));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../app/useAuthStatus', () => ({
  useAuthStatus: () => ({ user: { uid: 'u1' }, profile: null, refreshProfile: vi.fn().mockResolvedValue(undefined) }),
}));
vi.mock('../../../../shared/errors/reportError', async (orig) => ({
  ...(await orig<typeof import('../../../../shared/errors/reportError')>()),
  reportError: vi.fn(),
}));
const { unlockVault, WrongPasswordError } = vi.hoisted(() => {
  class WrongPasswordError extends Error {}
  return { unlockVault: vi.fn(), WrongPasswordError };
});
vi.mock('../../../../core/services/EncryptionService', () => ({
  initializeEncryption: vi.fn(), migrateNotesAfterSetup: vi.fn(), recoverVaultWithCode: vi.fn(), changePassword: vi.fn(),
  unlockVault: (...args: unknown[]) => unlockVault(...args),
  VaultAlreadyExistsError: class extends Error {}, WrongPasswordError,
  WrongRecoveryCodeError: class extends Error {}, LoginPasswordNotUpdatedError: class extends Error {},
}));

const animate = vi.fn();
let reduce = false;

async function submit(password: string) {
  render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={vi.fn()} />);
  const input = await screen.findByLabelText('unlock_title');
  if (password) fireEvent.change(input, { target: { value: password } });
  fireEvent.submit(input.closest('form')!);
}

describe('MV-4a: отказ сейфа', () => {
  beforeEach(() => {
    animate.mockClear();
    unlockVault.mockReset();
    reduce = false;
    localStorage.clear();
    sessionStorage.clear();
    // jsdom не знает WAAPI — ставим шпиона на прототип.
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, ...args: unknown[]) {
      animate(this, ...args);
    };
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
  });

  it('неверный пароль — качается обёртка поля пароля, 360 мс, только transform', async () => {
    unlockVault.mockRejectedValue(new WrongPasswordError('wrong'));
    await submit('не тот пароль');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('unlock_wrong_password'));
    expect(animate).toHaveBeenCalledTimes(1);
    const [el, keyframes, options] = animate.mock.calls[0] as [HTMLElement, Record<string, string[]>, { duration: number }];
    expect(el).toBe(screen.getByTestId('vault-password-field'));
    expect(el.contains(screen.getByLabelText('unlock_title'))).toBe(true);
    expect(Object.keys(keyframes)).toEqual(['transform']);
    expect(options.duration).toBe(360);
  });

  it('при «уменьшить движение» поле не качается, ошибка остаётся', async () => {
    reduce = true;
    unlockVault.mockRejectedValue(new WrongPasswordError('wrong'));
    await submit('не тот пароль');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('unlock_wrong_password'));
    expect(animate).not.toHaveBeenCalled();
  });

  it('сетевой сбой поле не качает', async () => {
    unlockVault.mockRejectedValue(new Error('network'));
    await submit('какой-то пароль');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('unlock_cloud_unreachable'));
    expect(animate).not.toHaveBeenCalled();
  });

  it('пустое поле — проверки пароля нет, качания нет', async () => {
    await submit('');
    expect(unlockVault).not.toHaveBeenCalled();
    expect(animate).not.toHaveBeenCalled();
  });
});
