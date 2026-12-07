import { takePendingLoginPassword, clearPendingLoginPassword, setPendingLoginPassword } from '../crypto/pendingLoginPassword';
import { VAULT_PASSWORD_CONVERGED_EVENT } from '../crypto/vaultEvents';
import { STORAGE_KEYS } from '../../shared/constants/storageKeys';
import {
  deriveMasterKey,
  generateDataKey,
  wrapDataKey,
  unwrapDataKey,
  unwrapDataKeyWithPassword,
  PBKDF2_ITERATIONS,
  encryptContent,
  decryptContent,
  setSessionKey,
  getSessionKey,
  clearSessionKey,
  isVaultUnlocked,
  keysEquivalent,
} from '../crypto/encrypt';
import {
  generateRecoveryCode,
  wrapDataKeyWithRecoveryCode,
  unwrapDataKeyWithRecoveryCode,
} from '../crypto/recoveryCode';
import { setEncryptionEnabled } from '../crypto/cryptoHelpers';
import { broadcastManualLock, setRememberDevice } from '../crypto/useEncryptionStore';
import { saveDeviceKey } from '../crypto/keyVaultCache';
import { SyncService } from './SyncService';
import {
  saveEncryptionMeta,
  getEncryptionMeta,
  generateSalt,
  saltToBase64,
  saltFromBase64,
  ENCRYPTION_META_VERSION,
  VERIFICATION_PLAINTEXT,
} from './EncryptionMetaService';
import type { MigrationProgress } from '../crypto/encryptMigration';
import { hasLegacyEncryption, hasVault } from './LegacyKeyMigration';
import { DataProvider } from '../data';
import { updateUserPassword, getCurrentUser } from '../auth';
import { reportError } from '../../shared/errors/reportError';

export { hasVault, hasLegacyEncryption };

export async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return deriveMasterKey(password, salt);
}

export async function encrypt(data: string, key: CryptoKey): Promise<string> {
  return encryptContent(data, key);
}

export async function decrypt(data: string, key: CryptoKey): Promise<string> {
  return decryptContent(data, key);
}

async function createVerification(dataKey: CryptoKey): Promise<string> {
  return encryptContent(VERIFICATION_PLAINTEXT, dataKey);
}

function isWrongKeyOperationError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'OperationError';
}

async function verifyKey(dataKey: CryptoKey, verification: string): Promise<boolean> {
  try {
    const result = await decryptContent(verification, dataKey);
    return result === VERIFICATION_PLAINTEXT;
  } catch (e) {
    if (isWrongKeyOperationError(e)) {
      return false;
    }
    reportError(e, { action: 'verifyKey' });
    throw e;
  }
}

export class VaultAlreadyExistsError extends Error {
  constructor() {
    super('VAULT_EXISTS');
    this.name = 'VaultAlreadyExistsError';
  }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('WRONG_PASSWORD');
    this.name = 'WrongPasswordError';
  }
}

export class WrongRecoveryCodeError extends Error {
  constructor() {
    super('WRONG_RECOVERY_CODE');
    this.name = 'WrongRecoveryCodeError';
  }
}

/** Аудит 03.12 обл. 4 Н-2: пароль входа уже новый, а сейф не перешифровался (сбой
 *  сети). Сейф открывается прежним паролем и сведётся к новому при разблокировке (D-28). */
export class VaultPasswordPendingError extends Error {
  constructor() {
    super('VAULT_PASSWORD_PENDING');
    this.name = 'VaultPasswordPendingError';
  }
}

/** Сейф восстановлен кодом, но пароль входа не обновился (отказ auth-провайдера). */
export class LoginPasswordNotUpdatedError extends Error {
  constructor() {
    super('LOGIN_PASSWORD_NOT_UPDATED');
    this.name = 'LoginPasswordNotUpdatedError';
  }
}

export async function initializeEncryption(
  userId: string,
  password: string,
  customRecoveryCode?: string,
  autoCreated?: boolean,
): Promise<{ recoveryCode: string }> {
  // Здесь генерируется НОВЫЙ data key, поэтому запись меты поверх существующей
  // навсегда отвязывает уже зашифрованные заметки: старый ключ после этого
  // взять негде. Создаём сейф только при положительном ответе «в профиле
  // ничего нет».
  //
  // Ошибку чтения профиля сознательно не глотаем: «не удалось прочитать» —
  // это не «меты нет». Исключение уходит наружу, и точка входа показывает
  // отказ, а не заводит второй сейф поверх первого.
  //
  // Проверяются оба вида: новая encryption_meta и старая пара
  // encryption_salt + encrypted_data_key (для неё правильный путь —
  // миграция в LegacyKeyMigration, а не создание заново).
  const profile = await DataProvider.getEncryptionMeta(userId);
  const legacy = hasLegacyEncryption(profile as { encryptionSalt?: string; encryptedDataKey?: string } | null);
  if ((profile?.encryptionMeta != null) || legacy) throw new VaultAlreadyExistsError();

  const salt = generateSalt();
  const masterKey = await deriveMasterKey(password, salt);
  const dataKey = await generateDataKey();
  const wrappedDataKey = await wrapDataKey(dataKey, masterKey);
  const verification = await createVerification(dataKey);

  const recoveryCode = customRecoveryCode ?? generateRecoveryCode();
  const recoverySalt = generateSalt();
  const recoveryWrappedDataKey = await wrapDataKeyWithRecoveryCode(dataKey, recoveryCode, recoverySalt);

  await saveEncryptionMeta(userId, {
    salt: saltToBase64(salt),
    version: ENCRYPTION_META_VERSION,
    wrappedDataKey,
    verification,
    recoveryWrappedDataKey,
    recoverySalt: saltToBase64(recoverySalt),
    iterations: PBKDF2_ITERATIONS, // AUDIT-L7: фиксируем, чтобы unwrap не перебирал
    autoCreated,
  });

  setSessionKey(dataKey);
  setEncryptionEnabled(userId, true);

  if (autoCreated) {
    // NB-6: намеренно молча — сохранение ключа устройства при автосоздании
    // сейфа опционально (напр. режим инкогнито), тоста нет. Но флаг
    // «запомнено» ставим только если ключ действительно лёг.
    if (await saveDeviceKey(userId, dataKey)) setRememberDevice(true);
  }

  return { recoveryCode };
}

export async function unlockVault(userId: string, password: string): Promise<void> {
  const meta = await getEncryptionMeta(userId);
  if (!meta) throw new Error('Encryption not configured');

  let dataKey: CryptoKey;
  let usedLegacyIterations = false;
  try {
    const salt = saltFromBase64(meta.salt);
    // Tries the current PBKDF2 count, then the pre-SEC-36 one. Without the
    // fallback a vault wrapped at 300k reports WrongPasswordError for the
    // correct password — the user is locked out of their own notes.
    // AUDIT-L7: известные итерации — одна попытка вместо перебора 600k/300k.
    ({ dataKey, usedLegacyIterations } = await unwrapDataKeyWithPassword(meta.wrappedDataKey, password, salt, undefined, undefined, meta.iterations));
  } catch (e) {
    if (isWrongKeyOperationError(e)) {
      throw new WrongPasswordError();
    }
    reportError(e, { action: 'unlock_key_derivation', userId });
    throw e;
  }

  if (meta.verification) {
    const valid = await verifyKey(dataKey, meta.verification);
    if (!valid) throw new WrongPasswordError();
  }

  setSessionKey(dataKey);
  setEncryptionEnabled(userId, true);

  // D-28: сейф открыли не тем паролем, которым вошли (пароль входа сбросили по
  // почте) — перешифровываем сейф паролем входа, и пароли снова одинаковые.
  let passwordConverged = false;
  const loginPassword = takePendingLoginPassword(userId);
  // Аудит 03.12 обл. 4 (подозрения 1–2): флаг расхождения снимается здесь, когда пароли
  // действительно совпали, — для любого входа разблокировки (окно сейфа, замок на заметке).
  const clearOutOfSync = () => clearVaultPasswordPending(userId);
  // Событие «пароли сведены» (тост) — только когда сейф действительно перешифрован.
  const converged = () => {
    clearOutOfSync();
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(VAULT_PASSWORD_CONVERGED_EVENT));
  };
  if (loginPassword && loginPassword !== password) {
    try {
      await rewrapVaultPassword(userId, password, loginPassword);
      passwordConverged = true;
      converged();
    } catch (e) {
      // Сейф уже открыт — неудача сведения не повод его закрывать. Пароль входа возвращается:
      // следующая разблокировка в этой вкладке попробует снова (прежде он сгорал).
      setPendingLoginPassword(userId, loginPassword);
      reportError(e, { action: 'unlockVault_convergePassword', userId }, 'warning');
    }
  } else if (loginPassword && loginPassword === password) {
    clearOutOfSync();
  }

  // C-1 (F-017): Re-wrap legacy vaults (unwrapped with < PBKDF2_ITERATIONS)
  // to PBKDF2_ITERATIONS (600k) on unlock, if password convergence did not already re-wrap.
  await rewrapLegacyVaultIterations(
    userId,
    password,
    dataKey,
    { salt: meta.salt, wrappedDataKey: meta.wrappedDataKey, verification: meta.verification },
    usedLegacyIterations && !passwordConverged,
  );

  try {
    await SyncService.reviveLockedTasks(userId);
    void SyncService.syncPending(userId);
  } catch { /* non-critical */ }
}

/**
 * B-1 (R2-006): единственный переворот 300k-обёртки на 600k. Вызывается из
 * `unlockVault` и из пути входа по паролю (`AuthService.unlockVaultFromProfile`)
 * — раньше только из ручной разблокировки, и пользователь, который всегда
 * входит по паролю, держал сейф на 300k вечно, несмотря на обещание SECURITY.md.
 *
 * Ошибка не роняет вход: сейф уже открыт, и попытка повторится в следующий раз.
 *
 * `opened` — то, чем сейф реально открыли. Поля записи берутся из
 * перечитанной `latest`, поэтому вызывающему не обязательно знать recovery
 * или autoCreated: неполная проекция не может стереть код восстановления.
 */
export async function rewrapLegacyVaultIterations(
  userId: string,
  password: string,
  dataKey: CryptoKey,
  opened: { salt: string; wrappedDataKey: string; verification?: string | undefined },
  usedLegacyIterations: boolean,
): Promise<void> {
  if (!usedLegacyIterations) return;
  try {
    const newSalt = generateSalt();
    const newMasterKey = await deriveMasterKey(password, newSalt, PBKDF2_ITERATIONS);
    const newWrappedDataKey = await wrapDataKey(dataKey, newMasterKey);

    // Проверка обязательна до записи: перевёрнутый wrap в базе — это сейф,
    // который больше не открывается. Кандидат разворачивается тем же ключом,
    // которым был свёрнут (вторая деривация детерминирована и ничего не
    // доказывает), и сравнивается с ключом сессии; verification-строка, если
    // она есть, проверяется поверх. Без verification сравнение с ключом
    // сессии — единственное доступное доказательство.
    const unwrappedCandidate = await unwrapDataKey(newWrappedDataKey, newMasterKey);
    const sameKey = await keysEquivalent(unwrappedCandidate, dataKey);
    const matchesVerification = opened.verification
      ? await verifyKey(unwrappedCandidate, opened.verification)
      : true;
    if (!sameKey || !matchesVerification) {
      throw new Error('Re-wrap verification failed');
    }

    // Мету перечитывают: пока мы деривали ключ, её могла переписать другая
    // вкладка (смена пароля, миграция ключа). Затирать чужую запись своим
    // wrap безопасно только пока тот же data key — иначе заметки теряются.
    const latest = await getEncryptionMeta(userId);
    const stale = !latest
      || latest.wrappedDataKey !== opened.wrappedDataKey
      || latest.salt !== opened.salt;
    if (!latest || stale) {
      reportError(
        new Error('vault meta changed during re-wrap'),
        { action: 'unlockVault_legacyRewrapSkipped', userId },
        'warning',
      );
      return;
    }

    // Пишем из перечитанной меты, а не из проекции вызывающего: recovery code
    // и флаг авто-создания переживают переворот (урок 0.9.14 — потеря
    // `autoCreated`).
    await saveEncryptionMeta(userId, {
      salt: saltToBase64(newSalt),
      version: latest.version ?? ENCRYPTION_META_VERSION,
      wrappedDataKey: newWrappedDataKey,
      verification: latest.verification || opened.verification || '',
      recoveryWrappedDataKey: latest.recoveryWrappedDataKey,
      recoverySalt: latest.recoverySalt,
      iterations: PBKDF2_ITERATIONS,
      autoCreated: latest.autoCreated,
    });
  } catch (e) {
    reportError(e, { action: 'unlockVault_legacyRewrap', userId }, 'warning');
  }
}

export { VAULT_PASSWORD_CONVERGED_EVENT };

export async function recoverVaultWithCode(
  userId: string,
  recoveryCode: string,
  newPassword: string,
): Promise<void> {
  const meta = await getEncryptionMeta(userId);
  if (!meta) throw new Error('Encryption not configured');
  if (!meta.recoveryWrappedDataKey || !meta.recoverySalt) {
    throw new Error('NO_RECOVERY_CODE');
  }

  let dataKey: CryptoKey;
  try {
    const recoverySalt = saltFromBase64(meta.recoverySalt);
    dataKey = await unwrapDataKeyWithRecoveryCode(meta.recoveryWrappedDataKey, recoveryCode, recoverySalt);
  } catch (e) {
    if (isWrongKeyOperationError(e)) {
      throw new WrongRecoveryCodeError();
    }
    reportError(e, { action: 'recover_key_derivation', userId });
    throw e;
  }

  if (meta.verification) {
    const valid = await verifyKey(dataKey, meta.verification);
    if (!valid) throw new WrongRecoveryCodeError();
  }

  const newSalt = generateSalt();
  const newMasterKey = await deriveMasterKey(newPassword, newSalt);
  const newWrappedDataKey = await wrapDataKey(dataKey, newMasterKey);

  await saveEncryptionMeta(userId, {
    salt: saltToBase64(newSalt),
    version: ENCRYPTION_META_VERSION,
    wrappedDataKey: newWrappedDataKey,
    verification: meta.verification || (await createVerification(dataKey)),
    recoveryWrappedDataKey: meta.recoveryWrappedDataKey,
    recoverySalt: meta.recoverySalt,
    autoCreated: meta.autoCreated,
    // AUDIT-L7: ключ только что перевёрнут на PBKDF2_ITERATIONS — запись
    // обязана сказать об этом. Унаследовать прежнее значение и промолчать
    // значит однажды, при подъёме константы, развести число в мете с числом
    // в ключе: unwrap с `knownIterations` фолбэка не имеет, и сейф не откроется.
    iterations: PBKDF2_ITERATIONS,
  });

  setSessionKey(dataKey);
  setEncryptionEnabled(userId, true);
  try {
    await SyncService.reviveLockedTasks(userId);
    void SyncService.syncPending(userId);
  } catch { /* non-critical */ }

  // Восстановление ставит новый пароль и на сейф, и на вход — они снова одинаковые.
  // Отложенный пароль входа стирается только после успешной смены: при отказе он
  // нужен unlockVault, чтобы свести пароли позже. Сейф уже перевёрнут — не откатываем,
  // а называем отказ (код восстановления остаётся рабочим, повтор безопасен).
  if (getCurrentUser()) {
    try {
      await updateUserPassword(newPassword);
    } catch (e) {
      reportError(e, { action: 'recoverVault_updateUserPassword', userId });
      throw new LoginPasswordNotUpdatedError();
    }
  }
  clearPendingLoginPassword(userId);
  clearVaultPasswordPending(userId);
}

export class KeyNotExtractableError extends Error {
  constructor(message = 'KEY_NOT_EXTRACTABLE: encryption password required to re-wrap data key') {
    super(message);
    this.name = 'KeyNotExtractableError';
  }
}

export async function generateRecoveryCodeForExistingVault(userId: string, password?: string): Promise<string> {
  const currentKey = getSessionKey();
  if (!currentKey) throw new Error('Vault is locked');

  const meta = await getEncryptionMeta(userId);
  if (!meta) throw new Error('Encryption not configured');

  let keyToWrap: CryptoKey;
  if (!currentKey.extractable) {
    if (!password) {
      throw new KeyNotExtractableError();
    }
    try {
      const oldSalt = saltFromBase64(meta.salt);
      ({ dataKey: keyToWrap } = await unwrapDataKeyWithPassword(meta.wrappedDataKey, password, oldSalt, undefined, undefined, meta.iterations));
    } catch (e) {
      if (isWrongKeyOperationError(e)) {
        throw new WrongPasswordError();
      }
      reportError(e, { action: 'generateRecoveryCode_unwrap', userId });
      throw e;
    }
    if (meta.verification) {
      const valid = await verifyKey(keyToWrap, meta.verification);
      if (!valid) throw new WrongPasswordError();
    }
    // CRITICAL: Do NOT call setSessionKey(keyToWrap) here.
    // The session key remains the non-extractable device key.
  } else {
    keyToWrap = currentKey;
  }

  const recoveryCode = generateRecoveryCode();
  const recoverySalt = generateSalt();
  const recoveryWrappedDataKey = await wrapDataKeyWithRecoveryCode(keyToWrap, recoveryCode, recoverySalt);

  await saveEncryptionMeta(userId, {
    ...meta,
    version: ENCRYPTION_META_VERSION,
    recoveryWrappedDataKey,
    recoverySalt: saltToBase64(recoverySalt),
  });

  return recoveryCode;
}

export function lockVault(_userId: string): void {
  clearSessionKey();
  broadcastManualLock();
}

export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  // Аудит 03.12 обл. 4 Н-2: вход — первым, сейф — вторым. Прежде сейф перешифровывался
  // первым, и обрыв сети между шагами ронял и откат: вход старый, сейф новый, а
  // человеку — «не удалось». Теперь: текущий пароль проверяется ключом сейфа до смены
  // входа (опечатка не меняет вход); отказ смены входа — не менялось ничего; отказ
  // сейфа после — расхождение «вход новый, сейф старый», которое сводит D-28.
  const unwrapped = await unwrapVaultKey(userId, currentPassword);
  if (getCurrentUser()) await updateUserPassword(newPassword);
  let next: Awaited<ReturnType<typeof rewrapMeta>> | undefined;
  try {
    // Ревью: обёртка строится внутри try — любой сбой после смены входа (и деривации тоже)
    // остаётся расхождением, которое сводит D-28, а не голой ошибкой.
    next = await rewrapMeta(unwrapped, newPassword);
    await saveEncryptionMeta(userId, next);
  } catch (e) {
    reportError(e, { action: 'changePassword_rewrapAfterLogin', userId });
    setPendingLoginPassword(userId, newPassword);
    // Дейлик 07.12-2 Н-2: пароль в памяти вкладки сгорал при перезагрузке, и сейф
    // оставался на прежнем пароле. Готовая обёртка (без пароля) переживает перезагрузку
    // и досылается сама — `flushVaultPasswordPending` при старте и при возврате сети.
    if (next) try {
      localStorage.setItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId), JSON.stringify({
        basedOn: { salt: unwrapped.meta.salt, wrappedDataKey: unwrapped.meta.wrappedDataKey },
        next: { salt: next.salt, wrappedDataKey: next.wrappedDataKey, iterations: next.iterations, verification: next.verification },
      }));
    } catch { /* приватный режим: остаётся путь D-28 через пароль в памяти */ }
    try { sessionStorage.setItem(STORAGE_KEYS.VAULT_AUTO_UNLOCK_FAILED(userId), '1'); } catch { /* только подсказка баннера */ }
    throw new VaultPasswordPendingError();
  }
  setSessionKey(unwrapped.dataKey);
  clearPendingLoginPassword(userId);
  clearVaultPasswordPending(userId);
}

/** Сейф и вход снова на одном пароле: снять флаг расхождения и недосланную обёртку (Н-3). */
function clearVaultPasswordPending(userId: string): void {
  try { sessionStorage.removeItem(STORAGE_KEYS.VAULT_AUTO_UNLOCK_FAILED(userId)); } catch { /* намеренно: только подсказка баннера */ }
  try { localStorage.removeItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId)); } catch { /* намеренно: приватный режим — записи и нет */ }
}

/**
 * Дослать обёртку, не дошедшую при смене пароля. Пишет, только если мета в облаке
 * всё ещё та, от которой считали (`basedOn`): иначе её уже переписали (другая вкладка,
 * восстановление кодом, сведение D-28) — запись снимается без записи. Сбой чтения или
 * записи — запись остаётся до следующей попытки («нет ответа» ≠ «уже не нужно»).
 * Возвращает true, если сейф перешёл на новый пароль.
 */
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
    const latest = await getEncryptionMeta(userId);
    if (latest && latest.salt === next.salt && latest.wrappedDataKey === next.wrappedDataKey) {
      clearVaultPasswordPending(userId);   // уже дошла (другая вкладка)
      return true;
    }
    if (!latest || latest.salt !== basedOn.salt || latest.wrappedDataKey !== basedOn.wrappedDataKey) {
      reportError(new Error('vault meta changed before pending rewrap'), { action: 'vaultPendingRewrap_stale', userId }, 'warning');
      try { localStorage.removeItem(STORAGE_KEYS.VAULT_PENDING_REWRAP(userId)); } catch { /* приватный режим */ }
      return false;
    }
    // Из перечитанной меты: код восстановления и autoCreated переживают досылку.
    await saveEncryptionMeta(userId, {
      salt: next.salt,
      version: latest.version ?? ENCRYPTION_META_VERSION,
      wrappedDataKey: next.wrappedDataKey,
      verification: latest.verification || next.verification,
      recoveryWrappedDataKey: latest.recoveryWrappedDataKey,
      recoverySalt: latest.recoverySalt,
      autoCreated: latest.autoCreated,
      iterations: next.iterations,
    });
  } catch (e) {
    reportError(e, { action: 'vaultPendingRewrap_flush', userId }, 'warning');
    return false;
  }
  clearVaultPasswordPending(userId);
  clearPendingLoginPassword(userId);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(VAULT_PASSWORD_CONVERGED_EVENT));
  return true;
}

/**
 * Перешифровать ключ сейфа новым паролем, не трогая пароль входа. Ключ данных
 * не меняется, поэтому заметки перешифровывать не нужно.
 */
async function rewrapVaultPassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  await saveRewrappedVault(userId, await unwrapVaultKey(userId, currentPassword), newPassword);
}

/** Ключ данных под текущим паролем; неверный пароль — WrongPasswordError. */
async function unwrapVaultKey(userId: string, currentPassword: string): Promise<{ meta: NonNullable<Awaited<ReturnType<typeof getEncryptionMeta>>>; dataKey: CryptoKey }> {
  const meta = await getEncryptionMeta(userId);
  if (!meta) throw new Error('Encryption not configured');

  let dataKey: CryptoKey;
  try {
    const oldSalt = saltFromBase64(meta.salt);
    // Same fallback as unlockVault: changing the password on a legacy vault
    // must not be blocked by the iteration raise either.
    ({ dataKey } = await unwrapDataKeyWithPassword(meta.wrappedDataKey, currentPassword, oldSalt, undefined, undefined, meta.iterations));
  } catch (e) {
    if (isWrongKeyOperationError(e)) {
      throw new WrongPasswordError();
    }
    reportError(e, { action: 'changePassword_unwrap', userId });
    throw e;
  }

  if (meta.verification) {
    const valid = await verifyKey(dataKey, meta.verification);
    if (!valid) throw new WrongPasswordError();
  }

  return { meta, dataKey };
}

async function saveRewrappedVault(userId: string, unwrapped: Awaited<ReturnType<typeof unwrapVaultKey>>, newPassword: string): Promise<void> {
  await saveEncryptionMeta(userId, await rewrapMeta(unwrapped, newPassword));
  setSessionKey(unwrapped.dataKey);
}

async function rewrapMeta({ meta, dataKey }: Awaited<ReturnType<typeof unwrapVaultKey>>, newPassword: string) {
  const iterations = PBKDF2_ITERATIONS;
  const newSalt = generateSalt();
  const newMasterKey = await deriveMasterKey(newPassword, newSalt, iterations);
  const newWrappedDataKey = await wrapDataKey(dataKey, newMasterKey);

  return {
    salt: saltToBase64(newSalt),
    version: ENCRYPTION_META_VERSION,
    wrappedDataKey: newWrappedDataKey,
    verification: meta.verification || (await createVerification(dataKey)),
    recoveryWrappedDataKey: meta.recoveryWrappedDataKey,
    recoverySalt: meta.recoverySalt,
    autoCreated: meta.autoCreated,
    iterations,
  };
}

/**
 * @deprecated Use changePassword instead. Re-encryption of documents is unnecessary
 * because the data key does not change when changing the password.
 */
export async function changePasswordWithReEncrypt(
  userId: string,
  currentPassword: string,
  newPassword: string,
  onProgress?: (p: { done: number; total: number }) => void,
): Promise<void> {
  const result = await changePassword(userId, currentPassword, newPassword);
  if (onProgress) {
    onProgress({ done: 1, total: 1 });
  }
  return result;
}

export async function encryptAll(
  userId: string,
  onProgress?: (p: MigrationProgress) => void,
  signal?: AbortSignal,
): Promise<MigrationProgress> {
  if (!getSessionKey()) throw new Error('Vault is locked');
  // Миграция нужна раз в жизни сейфа — из стартового куска она вынесена (бюджет CI).
  const { encryptAllExistingNotes } = await import('../crypto/encryptMigration');
  return encryptAllExistingNotes(userId, onProgress, signal);
}

export interface PostSetupMigrationResult {
  encrypted: number;
  total: number;
  errors: number;
  success: boolean;
}

export async function migrateNotesAfterSetup(
  userId: string,
  onProgress?: (p: MigrationProgress) => void,
  signal?: AbortSignal,
): Promise<PostSetupMigrationResult> {
  let lastProgress: MigrationProgress = { total: 0, processed: 0, encrypted: 0, errors: 0 };
  const progressHandler = (p: MigrationProgress) => {
    lastProgress = p;
    onProgress?.(p);
  };
  try {
    const progress = await encryptAll(userId, progressHandler, signal);
    return {
      encrypted: progress.encrypted,
      total: progress.total,
      errors: progress.errors,
      success: progress.errors === 0,
    };
  } catch (err) {
    reportError(err, { action: 'migrateNotesAfterSetup', userId });
    return {
      encrypted: lastProgress.encrypted,
      total: lastProgress.total,
      errors: Math.max(1, lastProgress.errors),
      success: false,
    };
  }
}

function _generateEncryptionSalt(): Uint8Array<ArrayBuffer> {
  return generateSalt();
}

export { _generateEncryptionSalt as generateEncryptionSalt };

export const EncryptionService = {
  generateSalt: _generateEncryptionSalt,
  deriveKey,
  encrypt,
  decrypt,
  initializeEncryption,
  unlockVault,
  recoverVaultWithCode,
  generateRecoveryCodeForExistingVault,
  lockVault,
  changePassword,
  changePasswordWithReEncrypt,
  encryptAll,
  migrateNotesAfterSetup,
  isVaultUnlocked,
  WrongPasswordError,
  WrongRecoveryCodeError,
  VaultAlreadyExistsError,
  KeyNotExtractableError,
};
