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
// Аудит 10.12-2 (третий круг): «exceeded рядом с limit» ловил и длину, и размер, и частоту,
// а запрет «context|length» по всему телу прятал настоящую оплату при эхе запроса. Теперь —
// только явные слова оплаты и лимита ключа/трат; длина, размер, токены, частота — никогда
// (402 — всегда, 429 — частота: см. isQuotaRefusal и classifyProviderFailure).
// Ревью 0.11.50 (L1): «Budget has been exceeded!» (LiteLLM), «Credits exceeded», русское
// «недостаточно средств»; «billing» снят — эхо запроса со словом давало ложную оплату.
// Разовый аудит 11.12: «credit balance is too low» (Anthropic, 400); `token_limit_exceeded` —
// кредитный потолок OpenRouter (только точный код, не слово token); «too many requests» снят —
// частота отсекается по 429 раньше (isQuotaRefusal, classifyProviderFailure).
export const QUOTA_HINT_RE = /spending[\s_-]+(?:cap|limit)|quota|resource_exhausted|insufficient[\s_-]+(?:credits?|balance|funds)|credit\s+balance\s+is\s+too\s+low|token_limit_exceeded|(?:key|credits?|budget)[\s_-]+limit|budget[\s\w]{0,20}exceeded|credits?[\s\w]{0,20}exceeded|недостаточно\s+средств|пополните\s+баланс/i;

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
