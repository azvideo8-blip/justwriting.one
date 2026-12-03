// Мутация: убрать ветку app-wide в mapAIError — красный.
// Аудит 03.12, область 5: общий дневной потолок приложения на вызываемом пути (/api/<logic>)
// приходит 429 'resource-exhausted' с текстом сервера (напр. api/ai/summarizeDocument.logic.ts:156).
// Клиент различает «общий» и «личный» лимит (aiErrors GLOBAL_LIMIT, NoteAnalysisService:344,
// ArchiveAnalysisButton STOP_MESSAGES.global) — но mapAIError читает этот текст как личный.
import { describe, expect, it } from 'vitest';
import { mapAIError } from '../AIService';

// Ровно то, что бросает callAi (src/core/ai/callAi.ts) на ответ dispatcher'а 429.
const serverGlobalCap = Object.assign(
  new Error('The app-wide daily AI limit is reached. Try again tomorrow.'),
  { code: 'resource-exhausted', status: 429 },
);
const serverPersonalCap = Object.assign(new Error('Daily limit reached.'), { code: 'resource-exhausted', status: 429 });

describe('A5 audit: общий потолок ≠ личный лимит на вызываемом пути', () => {
  it('общий дневной потолок приложения → GLOBAL_LIMIT', () => {
    expect(mapAIError(serverGlobalCap)).toBe('GLOBAL_LIMIT');
  });
  it('личный лимит остаётся DAILY_LIMIT', () => {
    expect(mapAIError(serverPersonalCap)).toBe('DAILY_LIMIT');
  });
});
