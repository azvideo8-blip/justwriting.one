// Дейлик 07.12-2 Н-2: досылка недошедшей смены пароля сейфа. Отдельный модуль, который
// грузится по требованию (`import()` в useEncryptionSetup и AuthService): EncryptionService
// тянет за собой большой кусок, а досылка нужна только после сбоя смены пароля. Модуль
// не импортирует EncryptionService: иначе `import()` в стартовом чанке несёт его список
// предзагрузки (CI пакета 0.11.44: +246 байт gzip стартового чанка).
import { updateEncryptionMetaIf, ENCRYPTION_META_VERSION } from './EncryptionMetaService';
import { clearPendingLoginPassword } from '../crypto/pendingLoginPassword';
import { VAULT_PASSWORD_CONVERGED_EVENT } from '../crypto/vaultEvents';
import { STORAGE_KEYS } from '../../shared/constants/storageKeys';
import { reportError } from '../../shared/errors/reportError';

/**
 * Дослать обёртку, не дошедшую при смене пароля. Пишет, только если мета в облаке
 * всё ещё та, от которой считали (`basedOn`): иначе её уже переписали (другая вкладка,
 * восстановление кодом, сведение D-28) — запись снимается без записи. Сбой чтения или
 * записи — запись остаётся до следующей попытки («нет ответа» ≠ «уже не нужно»).
 * Возвращает true, если сейф перешёл на новый пароль.
 */
/** Тот же снимок, что `clearVaultPasswordPending` в EncryptionService (без импорта — см. выше). */
function clearPending(userId: string): void {
  try { sessionStorage.removeItem(STORAGE_KEYS.VAULT_AUTO_UNLOCK_FAILED(userId)); } catch { /* намеренно: только подсказка баннера */ }
  try { localStorage.removeItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId)); } catch { /* намеренно: приватный режим — записи и нет */ }
}

export async function flushVaultPasswordPending(userId: string): Promise<boolean> {
  let rec: { basedOn: { salt: string; wrappedDataKey: string }; next: { salt: string; wrappedDataKey: string; iterations: number; verification: string } };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId));
    if (!raw) return false;
    rec = JSON.parse(raw);
  } catch { return false; }
  const { basedOn, next } = rec ?? {};
  if (!basedOn?.salt || !basedOn.wrappedDataKey || !next?.salt || !next.wrappedDataKey || !next.iterations) {
    try { localStorage.removeItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId)); } catch { /* приватный режим */ }
    return false;
  }
  try {
    // Аудит 13.12 (Н-2): сверка с `basedOn` и запись — одним условием по версии строки;
    // мету переписали между чтением и записью — решаем заново по свежей.
    let outcome = 'stale' as 'written' | 'arrived' | 'stale';
    await updateEncryptionMetaIf(userId, latest => {
      if (latest && latest.salt === next.salt && latest.wrappedDataKey === next.wrappedDataKey) {
        outcome = 'arrived';   // уже дошла (другая вкладка)
        return null;
      }
      if (!latest || latest.salt !== basedOn.salt || latest.wrappedDataKey !== basedOn.wrappedDataKey) {
        outcome = 'stale';
        return null;
      }
      outcome = 'written';
      // Из перечитанной меты: код восстановления и autoCreated переживают досылку.
      return {
        salt: next.salt,
        version: latest.version ?? ENCRYPTION_META_VERSION,
        wrappedDataKey: next.wrappedDataKey,
        verification: latest.verification || next.verification,
        recoveryWrappedDataKey: latest.recoveryWrappedDataKey,
        recoverySalt: latest.recoverySalt,
        autoCreated: latest.autoCreated,
        iterations: next.iterations,
      };
    });
    if (outcome === 'arrived') {
      clearPending(userId);
      return true;
    }
    if (outcome === 'stale') {
      reportError(new Error('vault meta changed before pending rewrap'), { action: 'vaultPendingRewrap_stale', userId }, 'warning');
      try { localStorage.removeItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId)); } catch { /* приватный режим */ }
      return false;
    }
  } catch (e) {
    reportError(e, { action: 'vaultPendingRewrap_flush', userId }, 'warning');
    return false;
  }
  clearPending(userId);
  clearPendingLoginPassword(userId);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(VAULT_PASSWORD_CONVERGED_EVENT));
  return true;
}
