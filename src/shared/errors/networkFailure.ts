// Вынесено из reportError (CI 03.12): mapAIError проверяет обрыв сети, а тесты
// подменяют reportError целиком — признак живёт отдельно, подмены его не задевают.

// Браузер не достучался до сервера: ноутбук просыпается, пропал Wi-Fi. Это не
// поломка — фоновые проходы повторяют запрос сами, — поэтому в журнал такое
// идёт предупреждением, а не красной ошибкой. Тексты Chrome / Safari / Firefox.
const NETWORK_FAILURE_RE = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource)/;
// B-9 (ревью 0.10.1): `@supabase/postgrest-js` при сбое `fetch` не бросает
// `TypeError`, а возвращает обычный объект `{ message: 'TypeError: Load failed',
// code: '', status: 0 }` (node_modules/@supabase/postgrest-js/dist/index.mjs:416-456),
// и провайдер делает `throw error`. Прежняя проверка `instanceof TypeError` такую
// форму не видела, и обрыв сети писался в журнал красной ошибкой.
const WRAPPED_NETWORK_FAILURE_RE = /^(TypeError|FetchError|NetworkError): (Failed to fetch|Load failed|NetworkError when attempting to fetch resource)/;

/** Сообщение ошибки в любой форме: `Error`, строка или plain-объект от провайдера. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : '';
}

export function isNetworkFailure(error: unknown): boolean {
  const text = errorText(error);
  if (!text) return false;
  return (error instanceof TypeError && NETWORK_FAILURE_RE.test(text)) || WRAPPED_NETWORK_FAILURE_RE.test(text);
}
