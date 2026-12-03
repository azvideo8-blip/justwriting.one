import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

/**
 * Код восстановления — в sessionStorage, откуда его показывает RecoveryCodeGate.
 * Зовётся сразу после создания сейфа, до перешифровки: та идёт минутами, и закрытая
 * посреди неё вкладка теряла код навсегда (ревью 0.11.36, аудит A36-7). false — не
 * записался (приватный режим): показывает тот, кто звал.
 */
export function handOffRecoveryCode(userId: string, code: string): boolean {
  try {
    sessionStorage.setItem(STORAGE_KEYS.PENDING_RECOVERY_CODE(userId), code);
    window.dispatchEvent(new CustomEvent('pending_recovery_code_updated'));
    return true;
  } catch {
    return false;
  }
}
