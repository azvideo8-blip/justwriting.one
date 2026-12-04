import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { EncryptionPasswordModal } from '../EncryptionPasswordModal';

// MV-4b: пароль подошёл — сейф открывается сразу, задерживается только снятие окна.
// Мутация: ждать анимацию ДО открытия сейфа (перенести `await leaveWindow(…)` выше
// `await unlockVault(…)`) → на нулевой миллисекунде сейф ещё заперт → первый красный.
// Мутация страховки: убрать `setTimeout(… cancel …)` в leaveWindow → последний красный.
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
vi.mock('../../../../core/crypto/keyVaultCache', () => ({
  saveDeviceKey: vi.fn().mockResolvedValue(true),
  clearDeviceKey: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../core/services/EncryptionMetaService', async (orig) => ({
  ...(await orig<object>()),
  getEncryptionMeta: vi.fn().mockResolvedValue(null),
}));
const { unlockVault } = vi.hoisted(() => ({ unlockVault: vi.fn() }));
vi.mock('../../../../core/services/EncryptionService', () => ({
  initializeEncryption: vi.fn(), migrateNotesAfterSetup: vi.fn(), recoverVaultWithCode: vi.fn(), changePassword: vi.fn(),
  unlockVault: (...args: unknown[]) => unlockVault(...args),
  VaultAlreadyExistsError: class extends Error {}, WrongPasswordError: class extends Error {},
  WrongRecoveryCodeError: class extends Error {}, LoginPasswordNotUpdatedError: class extends Error {},
}));

const animate = vi.fn();
let reduce = false;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function openModalAndSubmit(order: string[]) {
  unlockVault.mockImplementation(async () => { order.push('сейф открыт'); });
  const onDone = vi.fn(() => { order.push('окно снято'); });
  render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={onDone} />);
  await tick(0);
  const input = screen.getByLabelText('unlock_title');
  fireEvent.change(input, { target: { value: 'верный пароль' } });
  fireEvent.submit(input.closest('form')!);
  return onDone;
}

describe('MV-4b: открытие сейфа', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    animate.mockReset();
    unlockVault.mockReset();
    reduce = false;
    localStorage.clear();
    sessionStorage.clear();
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, ...args: unknown[]) {
      return animate(this, ...args);
    };
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('сейф открыт сразу, окно снимается потом — и не позже 300 мс', async () => {
    const order: string[] = [];
    const onDone = await openModalAndSubmit(order);
    await tick(0);
    // Нулевая миллисекунда: сейф уже открыт, дужка пошла, окно ещё стоит.
    expect(order).toEqual(['сейф открыт']);
    expect(document.querySelector('.vault-shackle')!.getAttribute('data-open')).toBe('true');
    await tick(259);
    expect(onDone).not.toHaveBeenCalled();
    await tick(41);
    expect(order).toEqual(['сейф открыт', 'окно снято']);
  });

  it('окно гаснет вместе с подложкой: прозрачность + scale(.97), 180 мс', async () => {
    await openModalAndSubmit([]);
    await tick(300);
    const dialog = screen.getByRole('dialog');
    const calls = animate.mock.calls as [HTMLElement, Record<string, unknown[]>, { duration: number }][];
    const fade = calls.find(([el]) => el === dialog.parentElement);
    const scale = calls.find(([el]) => el === dialog);
    expect(fade?.[1]).toEqual({ opacity: [1, 0] });
    expect(fade?.[2].duration).toBe(180);
    expect(scale?.[1]).toEqual({ transform: ['scale(1)', 'scale(0.97)'] });
  });

  it('при «уменьшить движение» окно гаснет за 120 мс без масштаба и без ожидания дужки', async () => {
    reduce = true;
    const order: string[] = [];
    const onDone = await openModalAndSubmit(order);
    await tick(119);
    expect(onDone).not.toHaveBeenCalled();
    await tick(2);
    expect(order).toEqual(['сейф открыт', 'окно снято']);
    expect(animate).toHaveBeenCalledTimes(1);
    expect((animate.mock.calls[0] as unknown[])[1]).toEqual({ opacity: [1, 0] });
  });

  it('окно не сняли — через секунду оно возвращается на экран, а не висит невидимым', async () => {
    const cancel = vi.fn();
    animate.mockReturnValue({ cancel });
    await openModalAndSubmit([]);
    await tick(300);
    expect(cancel).not.toHaveBeenCalled();
    await tick(1200);
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});
