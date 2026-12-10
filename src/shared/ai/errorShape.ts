// W-4: что разрешено напечатать про сбой поставщика в серверном журнале.
//
// Провайдеры в ответах 4xx эхом возвращают кусок отправленного запроса — то есть
// текст заметки, её заголовок, портрет, память и реплики диалога. `console.error(tag, e)`
// с объектом целиком уносит это в журнал, который читают люди и инструменты без
// доступа к сейфу пользователя. Здесь нет ни сообщения, ни тела: только статус,
// имя класса ошибки и код — и только если они выглядят как служебная метка.
const SAFE_TOKEN = /^[A-Za-z0-9_$.:-]{1,60}$/;

function slug(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return SAFE_TOKEN.test(trimmed) ? trimmed : undefined;
}

/**
 * Одна строка для журнала: `status=429 name=APICallError code=model_not_found`.
 * Пустая метка не подделывается содержимым ошибки — неподходящее значение
 * просто не печатается.
 */
export function safeErrorShape(e: unknown, status?: number | string): string {
  const err = e as { name?: unknown; code?: unknown; statusCode?: unknown; lastError?: { statusCode?: unknown } } | null | undefined;
  const parts: string[] = [];
  // Дейлик 09.12 Н-7: AI SDK кладёт статус в APICallError.statusCode (после повторов —
  // RetryError.lastError) — без этого 402/403/429/500 в журнале были одним name=…
  const statusToken = slug(status ?? err?.statusCode ?? err?.lastError?.statusCode);
  if (statusToken !== undefined) parts.push(`status=${statusToken}`);
  const name = slug(err?.name);
  if (name !== undefined) parts.push(`name=${name}`);
  const code = slug(err?.code);
  if (code !== undefined) parts.push(`code=${code}`);
  return parts.join(' ');
}

/** Слова отказа по квоте в теле 4xx поставщика (R7Q-016: само тело не печатается). */
// Дейлик 09.12-2 (подозрение 3): голое «exceeded» ловило и «context length exceeded» (400 —
// слишком длинный запрос, не оплата). «exceeded» — только рядом со словом о лимите/оплате
// (до или после: «exceeded your monthly spending limit», дейлик 10.12 Н-3). Тело со словом
// «context»/«length» — длина запроса («exceeded the context limit»), не оплата: обе ветки «exceeded».
export const QUOTA_HINT_RE = /spending cap|quota|resource_exhausted|too many requests|^(?![\s\S]*(?:context|length))[\s\S]*?(?:(?:limit|cap|credits?|budget|balance)[\s\w()]{0,20}exceeded|exceeded[\s\w()]{0,30}(?:limit|cap|credits?|budget|balance))/i;

/**
 * Дейлик 09.12 Н-5: тот же отказ по квоте, что вызываемый путь видит через `quotaHint`
 * (provider.ts) → providerAiError, — для потокового чата. 402 — всегда; иной 4xx — по слову
 * в теле (403 «лимит ключа»); 429 — частота, как в classifyProviderFailure.
 */
export function isQuotaRefusal(status: unknown, body: unknown): boolean {
  if (status === 402) return true;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429
    && typeof body === 'string' && QUOTA_HINT_RE.test(body);
}
