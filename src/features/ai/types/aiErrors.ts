/**
 * Canonical AI error code union shared across AI services, transport, and UI hooks.
 * Wire values match the server and transport error codes byte-for-byte.
 */
export type AIErrorCode =
  | 'AUTH_REQUIRED'
  | 'AI_CONSENT_REQUIRED'
  | 'INDEXING_CONSENT_REQUIRED'
  | 'DISALLOWED_PHRASE'
  | 'DAILY_LIMIT'
  | 'BULK_LIMIT'
  | 'REASONING_LIMIT'
  | 'RATE_LIMIT'
  | 'GLOBAL_LIMIT'
  | 'TOO_LONG'
  | 'UPSTREAM'
  /** Н-6: у поставщика ИИ кончились средства или лимит ключа — не лимит человека. */
  | 'UPSTREAM_QUOTA'
  | 'SERVER_ERROR'
  | 'NETWORK'
  | 'MISCONFIGURED'
  | 'EMPTY_RESPONSE'
  | 'SERVICE_UNAVAILABLE'
  | 'ABORTED';

/** Лимит до завтра: проход останавливается. GLOBAL_LIMIT — общий потолок приложения
 *  (аудит 03.12 обл. 5 Н-3): тоже до завтра, но человеку называется отдельно. */
export function isDayLimitError(code?: string | null): boolean {
  return code === 'DAILY_LIMIT' || code === 'BULK_LIMIT' || code === 'GLOBAL_LIMIT';
}
