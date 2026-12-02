import { NoteAnalysisService, type AnalyzeResult } from '../features/ai/services/NoteAnalysisService';
import { findNoteRow, noteHiddenFromAI } from '../features/ai/utils/isExcludedFromAI';

// UX-1: мостик features/writing → features/ai (eslint-зона no-restricted-paths не даёт
// writing импортировать ai, как и у dictationAiWiring). «Сохранить и разобрать» в окне
// завершения зовёт разбор только после явного нажатия.

/** Номер из окна завершения бывает и постоянным — строку находим по любому (DA-4).
 *  Скрытие читаем заново и перед самим вызовом: нет строки или сбой чтения — не разбираем. */
export async function analyzeSavedNote(docId: string): Promise<AnalyzeResult> {
  const row = await findNoteRow(docId);
  if (!row || await noteHiddenFromAI(docId)) return { ok: false, error: 'EXCLUDED' };
  return NoteAnalysisService.analyze(row.id);
}

export const isNoteHiddenFromAI = noteHiddenFromAI;
