import { processPendingPurges } from '../../../core/storage/localDb';
import { clearDeviceKey } from '../../../core/crypto/keyVaultCache';
import { reportError } from '../../../shared/errors/reportError';
import { clearAccountScopedStorage } from './accountScopedKeys';

/**
 * S-63 (S-48): доочистка удалённого аккаунта на старте — не только базы, но и
 * ключи localStorage этого uid (в том числе открытый `draft-<uid>`), как делает
 * wipeDeviceDataForUid. Живёт в auth: core не импортирует features.
 * Аудит 03.12 обл. 6 Н-2: и запомненный ключ сейфа (DY9-1) — иначе он оставался
 * в `jw-keycache` навсегда, если вкладка закрылась посреди стирания.
 */
export async function finishPendingPurges(): Promise<void> {
  for (const uid of await processPendingPurges()) {
    clearAccountScopedStorage(uid);
    await clearDeviceKey(uid).catch(e => reportError(e, { action: 'bootPurge_clearDeviceKey', userId: uid }));
  }
}
