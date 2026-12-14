import { DataProvider } from '../data';
import { toBase64, fromBase64 } from '../crypto/encrypt';

export interface EncryptionMeta {
  salt: string;
  version: number;
  wrappedDataKey: string;
  verification: string;
  recoveryWrappedDataKey?: string | undefined;
  recoverySalt?: string | undefined;
  /** AUDIT-L7: PBKDF2-итерации при wrap; отсутствует у старых сейфов. */
  iterations?: number | undefined;
  /** Сейф создан автоматически от пароля аккаунта при первом входе */
  autoCreated?: boolean | undefined;
}

const ENCRYPTION_META_VERSION = 2;
const VERIFICATION_PLAINTEXT = 'justwriting-verify-v1';

export { VERIFICATION_PLAINTEXT };

function metaRecord(meta: EncryptionMeta): Record<string, unknown> {
  const encryptionMeta: Record<string, unknown> = {
    salt: meta.salt,
    version: meta.version,
    wrappedDataKey: meta.wrappedDataKey,
    verification: meta.verification,
  };
  if (meta.recoveryWrappedDataKey) {
    encryptionMeta.recoveryWrappedDataKey = meta.recoveryWrappedDataKey;
  }
  if (meta.recoverySalt) {
    encryptionMeta.recoverySalt = meta.recoverySalt;
  }
  if (meta.iterations !== undefined) {
    encryptionMeta.iterations = meta.iterations;
  }
  if (meta.autoCreated !== undefined) {
    encryptionMeta.autoCreated = meta.autoCreated;
  }
  return encryptionMeta;
}

export async function saveEncryptionMeta(uid: string, meta: EncryptionMeta): Promise<void> {
  await DataProvider.saveEncryptionMeta(uid, {
    encryptionMeta: metaRecord(meta) as unknown as EncryptionMeta,
  });
}

/**
 * Аудит 13.12 (Н-2): запись меты поверх той, что прочитана, — условием по версии
 * строки. `change(latest)` строит новую мету из свежей или возвращает null — не писать.
 * Строку записали между чтением и записью (другая вкладка, восстановление, сведение
 * D-28, любая запись в users) — перечитываем и решаем заново. Результат — записанная
 * мета или null.
 */
export async function updateEncryptionMetaIf(
  uid: string,
  change: (latest: EncryptionMeta | null) => EncryptionMeta | null,
): Promise<EncryptionMeta | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await DataProvider.getEncryptionMetaVersioned(uid);
    if (!row) {
      if (change(null)) throw new Error('VAULT_META_ROW_MISSING');
      return null;
    }
    const next = change(parseMeta(row.data));
    if (!next) return null;
    if (await DataProvider.saveEncryptionMetaIfVersion(uid, row.version, {
      encryptionMeta: metaRecord(next) as unknown as EncryptionMeta,
    })) return next;
  }
  throw new Error('VAULT_META_CONFLICT');
}

export async function getEncryptionMeta(uid: string): Promise<EncryptionMeta | null> {
  const data = await DataProvider.getEncryptionMeta(uid);
  return data ? parseMeta(data) : null;
}

function parseMeta(data: Record<string, unknown>): EncryptionMeta | null {
  const rawMeta = data.encryptionMeta;
  if (!rawMeta || typeof rawMeta !== 'object') return null;
  const meta = rawMeta as Record<string, unknown>;
  if (!meta.salt || !meta.wrappedDataKey) return null;
  const salt = String(meta.salt);
  const wrappedDataKey = String(meta.wrappedDataKey);
  const verification = typeof meta.verification === 'string' ? meta.verification : '';
  const version = typeof meta.version === 'number' ? meta.version : 1;
  const recoveryWrappedDataKey = typeof meta.recoveryWrappedDataKey === 'string' ? meta.recoveryWrappedDataKey : undefined;
  const recoverySalt = typeof meta.recoverySalt === 'string' ? meta.recoverySalt : undefined;
  const iterations = typeof meta.iterations === 'number' && Number.isFinite(meta.iterations) && meta.iterations > 0
    ? meta.iterations
    : undefined;
  const autoCreated = meta.autoCreated === true;
  return {
    salt,
    version,
    wrappedDataKey,
    verification,
    recoveryWrappedDataKey,
    recoverySalt,
    iterations,
    autoCreated,
  };
}

export async function hasEncryptionMeta(uid: string): Promise<boolean> {
  const meta = await getEncryptionMeta(uid);
  return meta !== null;
}

export function generateSalt(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(16));
}

export function saltToBase64(salt: Uint8Array): string {
  return toBase64(salt);
}

export function saltFromBase64(b64: string): Uint8Array<ArrayBuffer> {
  return fromBase64(b64);
}

export { ENCRYPTION_META_VERSION };
