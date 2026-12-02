import type { ArchiveSession } from '../types';

/**
 * UX-6: фильтр «не разобрано» (ссылка из чата, `/archive?filter=unanalysed`). Скрытые от ИИ
 * в него не входят — их разбирать нельзя. Нет карты разобранности (сбой чтения, ещё читается) —
 * список не трогаем: «не прочиталось» не значит «все не разобраны».
 */
export function onlyUnanalysed<T extends Pick<ArchiveSession, 'id' | 'excludedFromAI'>>(
  sessions: T[],
  analysed: Record<string, boolean> | null,
): T[] {
  if (!analysed) return sessions;
  return sessions.filter(s => !s.excludedFromAI && !analysed[s.id]);
}
