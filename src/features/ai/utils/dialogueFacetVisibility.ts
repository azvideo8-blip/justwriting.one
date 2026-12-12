import type { AIDialogue } from '../../../core/storage/localDb';
import type { HiddenNoteIds } from './hiddenNoteIds';
import { citesAnyId } from './aiChatTransport';
import { isPastedAttachmentId } from './isExcludedFromAI';

/**
 * DY6-3 (приёмка 26.10, Н-2): одно правило видимости диалога-источника для
 * продюсера граней (AIProfileFacetBuilder) и стража на чтении
 * (AIProfileFacetService.getAll). Две копии разъезжаются — урок b5446718.
 * Диалог невидим, если: его нет на устройстве или удалён; его заметка-тема
 * скрыта/в корзине; любая реплика цитирует скрытую заметку.
 * S-63: «вставленный текст» (`pasted-<ts>`) строки в `documents` не имеет, правило
 * «заметки нет — нельзя» к нему не относится. Вырез живёт здесь, а не у каждого
 * вызывающего: копия без него (сверка портрета, 12.12) прятала грань навсегда.
 */
export function dialogueFacetVisible(
  dialogue: AIDialogue | undefined,
  hiddenIds: HiddenNoteIds,
): boolean {
  if (!dialogue || dialogue.deletedAt) return false;
  const hidden: HiddenNoteIds = { has: id => !isPastedAttachmentId(id) && hiddenIds.has(id), size: hiddenIds.size };
  return !dialogueCitesHidden(dialogue, hidden);
}

/**
 * Хвост плана 27.10 (§7): «тема или реплика ведут на скрытую заметку» — одна
 * формулировка для граней (выше) и proactive-блока. Удалённость диалога сюда не
 * входит: proactive её не проверял, и строже он стал бы только с замером.
 */
export function dialogueCitesHidden(
  dialogue: Pick<AIDialogue, 'documentId' | 'documentUuid' | 'messages'>,
  hiddenIds: HiddenNoteIds,
): boolean {
  // Случай #31: uuid один на всех устройствах, местный номер — только у автора.
  const noteKey = dialogue.documentUuid ?? dialogue.documentId;
  if (noteKey && hiddenIds.has(noteKey)) return true;
  return dialogue.messages.some(m => citesAnyId(m.content, hiddenIds));
}
