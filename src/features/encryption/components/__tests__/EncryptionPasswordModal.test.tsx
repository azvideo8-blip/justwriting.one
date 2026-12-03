import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { EncryptionPasswordModal } from '../EncryptionPasswordModal';

// D-28: сейф создаётся только из пароля от аккаунта — проверка идёт повторным входом.
const reauthenticate = vi.fn().mockResolvedValue(undefined);
vi.mock('../../../../core/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../core/auth')>()),
  getCurrentUser: () => ({ uid: 'user-1', email: 'user@example.com' }),
  reauthenticate: (...a: unknown[]) => reauthenticate(...a),
}));

vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}));

vi.mock('../../../../shared/components/Toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const mockRefreshProfile = vi.fn().mockResolvedValue(undefined);
vi.mock('../../../../app/useAuthStatus', () => ({
  useAuthStatus: () => ({ user: { uid: 'u1' }, profile: null, refreshProfile: mockRefreshProfile }),
}));

const initializeEncryption = vi.fn();
const migrateNotesAfterSetup = vi.fn().mockResolvedValue({ encrypted: 0, total: 0, errors: 0, success: true });
const mockShowToast = vi.fn();

vi.mock('../../../../shared/components/Toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

const { unlockVault, WrongPasswordError } = vi.hoisted(() => {
  class WrongPasswordError extends Error {}
  return {
    unlockVault: vi.fn(),
    WrongPasswordError,
  };
});

const rep = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/errors/reportError', async (orig) => ({
  ...(await orig<typeof import('../../../../shared/errors/reportError')>()),
  reportError: rep,
}));

vi.mock('../../../../core/services/EncryptionService', () => ({
  initializeEncryption: (...args: unknown[]) => initializeEncryption(...args),
  migrateNotesAfterSetup: (...args: unknown[]) => migrateNotesAfterSetup(...args),
  unlockVault: (...args: unknown[]) => unlockVault(...args),
  recoverVaultWithCode: vi.fn(),
  changePassword: vi.fn(),
  VaultAlreadyExistsError: class VaultAlreadyExistsError extends Error {},
  WrongPasswordError,
  WrongRecoveryCodeError: class WrongRecoveryCodeError extends Error {},
}));

// Сейф, заведённый из этого окна, раньше получал код восстановления, которого
// не видел никто: `handleSetup` вызывал `initializeEncryption` и выбрасывал
// возвращённый код.
describe('EncryptionPasswordModal, режим создания сейфа', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    initializeEncryption.mockResolvedValue({ recoveryCode: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX' });
    migrateNotesAfterSetup.mockResolvedValue({ encrypted: 0, total: 0, errors: 0, success: true });
    mockRefreshProfile.mockClear();
  });

  const submitSetup = () => {
    const fields = screen.getAllByPlaceholderText(/enc_new_password_placeholder|enc_confirm_password/);
    expect(fields).toHaveLength(2);
    for (const field of fields) {
      fireEvent.change(field, { target: { value: 'password123' } });
    }
    fireEvent.click(screen.getByText('enc_setup_submit'));
  };

  // Аудит 03.12 обл. 4 Н-1: окно из AppShell закрывалось своим успехом раньше, чем
  // показывало код. Код уходит в общий путь показа (RecoveryCodeGate, как при входе).
  const pendingCode = () => sessionStorage.getItem('pending_recovery_code_u1');

  it('код восстановления уходит в RecoveryCodeGate, окно завершается', async () => {
    sessionStorage.clear();
    const onDone = vi.fn();
    const seen = vi.fn();
    window.addEventListener('pending_recovery_code_updated', seen);
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={onDone} />);

    submitSetup();

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(initializeEncryption).toHaveBeenCalledWith('u1', 'password123');
    expect(pendingCode()).toBe('ABCD-EFGH-IJKL-MNOP-QRST-UVWX');
    expect(seen).toHaveBeenCalled();
    window.removeEventListener('pending_recovery_code_updated', seen);
  });

  // Ревью 0.11.36: код уходит в общий путь показа до перешифровки (она идёт минутами).
  // Мутация: перенести handOffRecoveryCode после migrateNotesAfterSetup — красный.
  it('код уже отдан, пока перешифровка ещё идёт', async () => {
    sessionStorage.clear();
    let finish: (v: unknown) => void = () => {};
    migrateNotesAfterSetup.mockImplementationOnce(() => new Promise(r => { finish = r; }));
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);
    submitSetup();
    await waitFor(() => expect(migrateNotesAfterSetup).toHaveBeenCalled());
    expect(pendingCode()).toBe('ABCD-EFGH-IJKL-MNOP-QRST-UVWX');
    await act(async () => { finish({ encrypted: 0, total: 0, errors: 0, success: true }); });
  });

  // Журнал 03.12: «сейф уже есть» (создан на другом устройстве) — ожидаемый отказ,
  // в журнал предупреждением; прочий сбой — ошибкой. Мутация: уровень всегда
  // 'error' → красный.
  it('сейф уже есть — в журнал предупреждением, прочий сбой — ошибкой', async () => {
    const { VaultAlreadyExistsError } = await import('../../../../core/services/EncryptionService');
    initializeEncryption.mockRejectedValueOnce(new VaultAlreadyExistsError());
    const { unmount } = render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);
    submitSetup();
    expect(await screen.findByText('enc_setup_vault_exists')).toBeTruthy();
    expect(rep).toHaveBeenLastCalledWith(expect.any(VaultAlreadyExistsError), expect.objectContaining({ action: 'initializeEncryption' }), 'warning');
    unmount();
    initializeEncryption.mockRejectedValueOnce(new Error('boom'));
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);
    submitSetup();
    expect(await screen.findByText('error_generic_action')).toBeTruthy();
    expect(rep).toHaveBeenLastCalledWith(expect.any(Error), expect.objectContaining({ action: 'initializeEncryption' }), 'error');
  });

  it('sessionStorage недоступен — окно показывает код само и ждёт подтверждения', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceeded'); });
    const onDone = vi.fn();
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={onDone} />);

    submitSetup();
    await waitFor(() => expect(screen.getByText('ABCD-EFGH-IJKL-MNOP-QRST-UVWX')).toBeTruthy());
    setItem.mockRestore();
    expect(onDone).not.toHaveBeenCalled();
    const continueBtn = screen.getByText('enc_recovery_code_continue_btn').closest('button');
    expect(continueBtn?.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('enc_recovery_code_continue_btn'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  // TEST-1 §1.6: два клика в одном кадре — initializeEncryption ровно один
  // раз. Второй проход в противном случае перезаписал бы мету сейфа и
  // осиротил показанный код восстановления.
  it('D-28: не создаёт сейф из пароля, который не подходит к аккаунту', async () => {
    reauthenticate.mockRejectedValueOnce(new Error('REAUTH_FAILED'));
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);

    const fields = screen.getAllByPlaceholderText(/enc_new_password_placeholder|enc_confirm_password/);
    for (const field of fields) fireEvent.change(field, { target: { value: 'not-my-account-pw' } });
    await act(async () => {
      screen.getByText('enc_setup_submit').closest('button')!.click();
    });

    expect(await screen.findByText('enc_setup_wrong_account_password')).toBeTruthy();
    expect(reauthenticate).toHaveBeenCalledWith('user@example.com', 'not-my-account-pw');
    expect(initializeEncryption).not.toHaveBeenCalled();
  });

  it('двойной сабмит создания вызывает initializeEncryption один раз', async () => {
    let resolveInit: (v: { recoveryCode: string }) => void = () => {};
    initializeEncryption.mockImplementation(() => new Promise<{ recoveryCode: string }>(res => { resolveInit = res; }));

    const onDone = vi.fn();
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={onDone} />);

    const fields = screen.getAllByPlaceholderText(/enc_new_password_placeholder|enc_confirm_password/);
    for (const field of fields) fireEvent.change(field, { target: { value: 'password123' } });

    const btn = screen.getByText('enc_setup_submit').closest('button')!;
    // Оба клика внутри ОДНОГО act: иначе React успевает применить
    // loading=true между ними, и тест проверяет disabled-кнопку, а не гвард
    // (ловушка «пустого теста» из тикета).
    await act(async () => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    resolveInit({ recoveryCode: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX' });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    expect(initializeEncryption).toHaveBeenCalledTimes(1);
  });

  it('запускает шифрование существующих заметок после успешного создания сейфа', async () => {
    migrateNotesAfterSetup.mockResolvedValueOnce({ encrypted: 3, total: 3, errors: 0, success: true });
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);

    submitSetup();

    await waitFor(() => expect(migrateNotesAfterSetup).toHaveBeenCalledWith('u1'));
    expect(mockShowToast).toHaveBeenCalledWith('settings_encrypt_done', 'success');
  });

  it('при ошибках миграции показывает предупреждение о частичном шифровании, но оставляет сейф включённым', async () => {
    migrateNotesAfterSetup.mockResolvedValueOnce({ encrypted: 1, total: 2, errors: 1, success: false });
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);

    submitSetup();

    await waitFor(() => expect(migrateNotesAfterSetup).toHaveBeenCalledWith('u1'));
    expect(mockShowToast).toHaveBeenCalledWith('settings_encrypt_partial', 'error');
    // Код восстановления всё равно выдан: сейф включён
    await waitFor(() => expect(sessionStorage.getItem('pending_recovery_code_u1')).toBe('ABCD-EFGH-IJKL-MNOP-QRST-UVWX'));
  });

  it('обновляет профиль после настройки, чтобы раздел не показывал «Шифрование не настроено»', async () => {
    render(<EncryptionPasswordModal mode="setup" userId="u1" onDone={vi.fn()} />);

    submitSetup();

    // Профиль обновляется authoritative-запросом сразу после initializeEncryption,
    // иначе plашка настроек читает пустой profile.encryptionMeta из старого снапшота.
    await waitFor(() => expect(mockRefreshProfile).toHaveBeenCalledTimes(1));
  });
});

describe('EncryptionPasswordModal, режим разблокировки (R-6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('показывает обычную подсказку для аккаунт-пароля при первом открытии', async () => {
    localStorage.setItem('vault_auto_created_u1', '1');
    render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('enc_unlock_subtitle_account_password')).toBeTruthy();
    });
    expect(screen.getByPlaceholderText('enc_account_password_placeholder')).toBeTruthy();
  });

  it('адаптирует подсказку на enc_unlock_subtitle_account_password_changed, если авторазблокировка на логине не удалась', async () => {
    localStorage.setItem('vault_auto_created_u1', '1');
    sessionStorage.setItem('vault_auto_unlock_failed_u1', '1');
    render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('enc_unlock_subtitle_account_password_changed')).toBeTruthy();
    });
    expect(screen.getByPlaceholderText('enc_previous_or_current_password_placeholder')).toBeTruthy();
  });

  it('переключает подсказку на changed и показывает hint при неверном пароле в модалке', async () => {
    localStorage.setItem('vault_auto_created_u1', '1');
    unlockVault.mockRejectedValueOnce(new WrongPasswordError('wrong'));

    render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('enc_unlock_subtitle_account_password')).toBeTruthy();
    });

    const input = screen.getByPlaceholderText('enc_account_password_placeholder');
    fireEvent.change(input, { target: { value: 'some-new-password' } });
    fireEvent.click(screen.getByText('enc_unlock_submit'));

    await waitFor(() => {
      expect(screen.getByText('enc_unlock_wrong_password_hint')).toBeTruthy();
      expect(screen.getByText('enc_unlock_subtitle_account_password_changed')).toBeTruthy();
    });
  });

  // Аудит 03.12 обл. 4: флаг снимает unlockVault, когда пароли сошлись (тест —
  // changePasswordOrder.a4n2). Окно его не трогает: прежде гасило баннер при разных паролях.
  it('окно не снимает флаг расхождения само — решает unlockVault', async () => {
    localStorage.setItem('vault_auto_created_u1', '1');
    sessionStorage.setItem('vault_auto_unlock_failed_u1', '1');
    unlockVault.mockResolvedValueOnce(undefined);

    const onDone = vi.fn();
    render(<EncryptionPasswordModal mode="unlock" userId="u1" onDone={onDone} />);

    await waitFor(() => {
      expect(screen.getByText('enc_unlock_subtitle_account_password_changed')).toBeTruthy();
    });

    const input = screen.getByPlaceholderText('enc_previous_or_current_password_placeholder');
    fireEvent.change(input, { target: { value: 'correct-password' } });
    fireEvent.click(screen.getByText('enc_unlock_submit'));

    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(sessionStorage.getItem('vault_auto_unlock_failed_u1')).toBe('1');
  });
});

