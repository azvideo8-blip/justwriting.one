import { isExcludedFromAI, isPastedAttachmentId, type ExcludableDoc } from './isExcludedFromAI';
import { extractCitationIds } from '../services/chatContext/citations';
import { reportError } from '../../../shared/errors/reportError';

export interface CitableNoteDoc extends ExcludableDoc {
  id: string;
  uuid?: string | undefined;
  linkedCloudId?: string | undefined;
}

/** Проверка «эту заметку ИИ видеть нельзя» по номеру из цитаты. */
export interface HiddenNoteIds {
  has(id: string): boolean;
  /** > 0 — фильтр действует (совместимо с прежним `Set`). */
  readonly size: number;
}

/**
 * AP-2 + приёмка ai-privacy (код-ревью, I-3): скрытой считается любая заметка,
 * которая НЕ разрешается в видимую на этом устройстве — по локальному номеру,
 * uuid или облачному номеру. Не только помеченная «скрыть», но и удалённая
 * навсегда, и заметка с другого устройства (там свои локальные номера) — то же
 * правило, что S-51: «нет заметки» = «нельзя». Пересказ без доказанно видимого
 * источника модели не уходит.
 */
export function hiddenNoteIdsFromDocs(docs: ReadonlyArray<CitableNoteDoc>): HiddenNoteIds {
  const visible = new Set<string>();
  for (const d of docs) {
    if (isExcludedFromAI(d)) continue;
    visible.add(d.id);
    if (d.uuid) visible.add(d.uuid);
    if (d.linkedCloudId) visible.add(d.linkedCloudId);
  }
  return { has: (id: string) => !visible.has(id), size: 1 };
}

/**
 * Аудит 02.12 (M-2): заметка-тема диалога скрыта — ответы о ней не уходят модели и
 * не становятся выводами, даже без ссылки `[#id]` (модель её не гарантирует). Одно
 * правило для истории хода, итога диалога, «Сохранить вывод» и вывода по согласию.
 * Номер — uuid, иначе местный (случай #31); не найден здесь — «скрыто».
 */
export function topicHidden(
  dialogue: { documentId?: string | undefined; documentUuid?: string | undefined } | null | undefined,
  hidden: HiddenNoteIds,
): boolean {
  const key = dialogue?.documentUuid ?? dialogue?.documentId;
  return !!key && hidden.has(key);
}

/** Чтение не удалось: «нет ответа» не значит «видно» — скрыто всё. */
export const ALL_NOTES_HIDDEN: HiddenNoteIds = { has: () => true, size: 1 };

/**
 * Приёмка ai-privacy (Vuln 3): цитирует ли текст скрытую заметку — для служебных
 * запросов, которые шлют модели кусок старого ответа (подсказки следующего
 * вопроса). Не прочиталась база — `true`: «нет ответа» не значит «не скрыта».
 */
export async function citesHiddenNote(
  text: string,
  loadDocs: () => Promise<ReadonlyArray<CitableNoteDoc>>,
  /** Заметка-тема диалога: скрыта — ответ о ней не уходит, даже без ссылки. */
  topicDocId?: string | null,
): Promise<boolean> {
  const ids = extractCitationIds(text);
  if (topicDocId) ids.push(topicDocId);
  if (ids.length === 0) return false;
  try {
    const hidden = hiddenNoteIdsFromDocs(await loadDocs());
    return ids.some(id => hidden.has(id));
  } catch {
    return true;
  }
}

/**
 * EC-1 (исследование 03.12, вариант 2; дейлик 03.12 Н-1): повтор вызова модели несёт
 * payload, собранный до первой отправки. Повтор — только если ни один его источник
 * не стал скрытым, удалённым или убранным в корзину с тех пор. Не прочиталось —
 * повтора нет. Одна точка для всех повторов; `modelRetryGate` требует её перед каждым.
 */
export async function retryStillVisible(
  sourceIds: readonly string[],
  loadDocs: () => Promise<ReadonlyArray<CitableNoteDoc>>,
): Promise<boolean> {
  // Вставленный текст (`pasted-…`) — не заметка, строки у него нет (S-63).
  const notes = sourceIds.filter(id => !isPastedAttachmentId(id));
  if (notes.length === 0) return true;
  try {
    const hidden = hiddenNoteIdsFromDocs(await loadDocs());
    return notes.every(id => !hidden.has(id));
  } catch (e) {
    reportError(e, { action: 'model_retry_visibility_recheck' });
    return false;
  }
}
