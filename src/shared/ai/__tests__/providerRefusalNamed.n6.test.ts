// Аудит 06.12, выпуск 0.11.37, пункт 5: «Отказ сервиса ИИ из-за лимита или оплаты назван
// понятно во всех действиях ИИ». Сервер (providerAiError) → HTTP (api/handlers.ts:58-70,
// CODE_TO_HTTP) → клиент (callAi.ts:120-124 → mapAIError → aiErrorToText).
// Мокается только край: HTTP-статус по таблице обработчика.
// Мутации (каждая — красный): снять ветку UPSTREAM_QUOTA у `unavailable` в mapAIError (402);
// снять ветку quota у `resource-exhausted` (403, векторы).
import { describe, it, expect } from 'vitest';
import { providerAiError } from '../../../../api/ai/pure';
import { mapAIError } from '../../../features/ai/services/AIService';
import { aiErrorToText } from '../aiErrorUtils';

const CODE_TO_HTTP: Record<string, number> = { 'resource-exhausted': 429, internal: 500, unavailable: 503 };

function shownToHuman(providerMessage: string): string {
  const err = providerAiError(new Error(providerMessage), 'MARKER_A37 fallback');
  const status = CODE_TO_HTTP[err.code] ?? 500;
  // callAi.ts:121-124: Error(body.error.message) + { code: body.error.code, status }
  const clientErr = Object.assign(new Error(err.message), { code: err.code, status });
  return aiErrorToText(mapAIError(clientErr));
}

describe('Н-6: отказ поставщика по лимиту/оплате — что видит человек', () => {
  it.each([
    ['OpenRouter 402 quota', '402: кончились средства'],
    ['OpenRouter 403 quota', '403: лимит ключа'],
    ['OpenRouter embed 400 quota', 'векторы: лимит'],
  ])('%s (%s) — текст называет лимит/оплату, а не «частые запросы»', (msg) => {
    const text = shownToHuman(msg);
    expect(text).not.toMatch(/Слишком частые запросы/);
    expect(text).toMatch(/лимит|оплат|средств/i);
  });
});
