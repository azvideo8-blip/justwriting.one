import { getLocalDb } from '../../../core/storage/localDb';
import { reportError } from '../../../shared/errors/reportError';
import { hiddenNoteIdsFromDocs } from './hiddenNoteIds';
import { dialogueFacetVisible } from './dialogueFacetVisibility';

/** Из чего собран текст, который уходит модели. */
interface AiSources {
  noteIds: Iterable<string>;
  dialogueIds?: Iterable<string>;
  /** Разговоры, из которых извлечена память (аудит 12.12-2, Н-4). Как в
   *  `dropDeadDialogueMemories`: удалён только разговор-надгробие; головы нет — не
   *  ужесточаем (разговор мог не доехать, у ручной памяти головы нет вовсе). */
  memoryDialogueIds?: Iterable<string>;
}

/**
 * Аудит 12.12 (правило 4): проход из нескольких вызовов модели идёт минуты, и
 * заметку скрывают или разговор удаляют посреди него — в этой вкладке, в соседней
 * или с другого устройства. Счётчик вкладки этого не видит, а база общая: перед
 * каждой отправкой источники перечитываются из IndexedDB. Нет заметки, скрыта,
 * в корзине; разговора нет, надгробие, ведёт на скрытую — `false`. Сбой чтения —
 * тоже `false`: «нет ответа» не значит «видно».
 */
export async function sourcesStillVisible(src: AiSources): Promise<boolean> {
  try {
    const db = await getLocalDb();
    const hidden = hiddenNoteIdsFromDocs(await db.getAll('documents'));
    for (const id of src.noteIds) if (hidden.has(id)) return false;
    for (const id of src.dialogueIds ?? []) {
      if (!dialogueFacetVisible(await db.get('aiDialogues', id), hidden)) return false;
    }
    for (const id of src.memoryDialogueIds ?? []) {
      if ((await db.get('aiDialogues', id))?.deletedAt) return false;
    }
    return true;
  } catch (e) {
    reportError(e, { action: 'ai_sources_recheck' });
    return false;
  }
}
