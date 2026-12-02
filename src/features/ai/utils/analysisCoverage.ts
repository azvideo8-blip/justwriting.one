import { getLocalDb } from '../../../core/storage/localDb';
import { isExcludedFromAI } from './isExcludedFromAI';
import { loadAnalysedIds } from './retrieval/docSnapshot';

/**
 * UX-6: сколько заметок собеседник действительно видит. С TR-9 он видит только разобранные,
 * а человек, который пишет и не всегда жмёт «Разобрать», получал «ничего не нашлось» при живых
 * записях. Счёт локальный, модели не уходит. Скрытые от ИИ и корзина — вне счёта: они не
 * «неразобранные», их разбирать нельзя. Сбой чтения — `null`: «нет ответа» не равно «0 из 0».
 */
export interface AnalysisCoverage { analysed: number; total: number }

export async function loadAnalysisCoverage(): Promise<AnalysisCoverage | null> {
  try {
    const db = await getLocalDb();
    const analysed = await loadAnalysedIds();
    let total = 0;
    let seen = 0;
    for (const d of await db.getAll('documents')) {
      if (isExcludedFromAI(d)) continue;
      total += 1;
      if (analysed.has(d.id)) seen += 1;
    }
    return { analysed: seen, total };
  } catch {
    return null;
  }
}
