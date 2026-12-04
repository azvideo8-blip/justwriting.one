import { SEALED_STRINGS, SEALED_ARRAYS } from './documents';
import { ownRows, ownRow } from './pageAll';
import { getSupabase } from '../../supabase/client';
import { ProviderRecord } from '../types';
import { toTimestampMs } from '../../utils/dateUtils';
import {
  DRAFT_FIELDS, DRAFT_REV, VERSION_FIELDS, DOCUMENT_FIELDS, toDb, fromDb,
} from './fields';

export async function getDraft(userId: string): Promise<ProviderRecord | null> {
  const { data, error } = await getSupabase()
    .from('drafts')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error != null) throw error;
  if (!ownRow(data, userId)) return null;
  return fromDb(DRAFT_REV, data);
}

/**
 * SF-2: запись возвращает серверную метку ряда (`updated_at`), которую поставил
 * триггер 0043, а не часы прибора. Вызывающему она нужна как отметка «до какой
 * облачной версии я написался» — без неё спор черновика решают часы устройства,
 * отстающего на минуты. `null` — метку не прочитали: это «не знаю», а не «нулевая».
 */
export async function saveDraft(userId: string, data: ProviderRecord): Promise<number | null> {
  const payload = toDb(DRAFT_FIELDS, { ...data, updatedAt: new Date(), userId });
  const { data: written, error } = await getSupabase()
    .from('drafts')
    .upsert(payload)
    .select('updated_at')
    .maybeSingle();
  if (error != null) throw error;
  return toTimestampMs((written as ProviderRecord | null)?.updated_at);
}

export async function updateDraft(userId: string, data: ProviderRecord): Promise<void> {
  const payload = toDb(DRAFT_FIELDS, { ...data, updatedAt: new Date() });
  delete payload.user_id;
  const { error } = await getSupabase()
    .from('drafts')
    .update(payload)
    .eq('user_id', userId);
  if (error != null) throw error;
}

export async function deleteDraft(userId: string): Promise<void> {
  const { error } = await getSupabase()
    .from('drafts')
    .delete()
    .eq('user_id', userId);
  if (error != null) throw error;
}

export async function getMigrationDrafts(userId: string): Promise<{ id: string; data: ProviderRecord }[]> {
  const { data, error } = await getSupabase()
    .from('drafts')
    .select('*')
    .eq('user_id', userId);
  if (error != null) throw error;
  return ownRows(data ?? [], userId).map(d => ({ id: d.user_id as string, data: fromDb(DRAFT_REV, d) }));
}

export async function executeMigrationBatch(ops: {
  type: 'version' | 'draft' | 'document';
  userId: string;
  documentId?: string;
  versionId?: string;
  draftId?: string;
  data: ProviderRecord;
}[]): Promise<void> {
  // Ошибку здесь глотать нельзя: вызывающий (encryptMigration) после
  // возврата помечает батч мигрированным и стирает чекпоинт. Отказ RLS или
  // конфликт ключа прошли бы как успех, и незашифрованная заметка осталась бы
  // в облаке навсегда — при том, что миграция отчиталась «готово».
  for (const op of ops) {
    if (op.type === 'version' && op.documentId && op.versionId) {
      const payload = toDb(VERSION_FIELDS, { ...op.data, documentId: op.documentId, userId: op.userId });
      delete payload.id;
      // Пакет 0.11.37 (A36-6 п. 2): только UPDATE существующей строки, не upsert —
      // версия, удалённая за время прохода (заметку удалили навсегда), не вставляется
      // обратно из снимка. Содержимое версии неизменно, поэтому условие на отметку не нужно:
      // перезапись той же версии шифротекстом безвредна.
      const { error } = await getSupabase().from('versions').update(payload)
        .eq('user_id', op.userId).eq('document_uuid', op.documentId).eq('version', payload.version as number);
      if (error != null) throw error;
    } else if (op.type === 'draft' && op.draftId) {
      // Правило 5 Н-1 (черновик, 03.12): только поверх ещё не запечатанного черновика.
      // Набранное за время прохода draftWriter пишет уже шифротекстом — снимок начала
      // прохода его не затирает; удалённый за это время черновик не воскресает.
      const payload = toDb(DRAFT_FIELDS, { ...op.data, userId: op.userId });
      delete payload.user_id;
      const { error } = await getSupabase().from('drafts').update(payload)
        .eq('user_id', op.userId).not('_encrypted', 'is', true);
      if (error != null) throw error;
    } else if (op.type === 'document' && op.documentId) {
      // Аудит 03.12 правило 5 Н-1: перешифровка пишет только то, что шифрует, и только
      // поверх ещё не запечатанной строки. Прежде — все колонки снимка начала прохода:
      // переименование, скрытие от ИИ, корзина за время прохода откатывались. Правка за
      // это время запечатала строку целиком (writeDocumentPatch) — проход её не трогает.
      const sealed: Record<string, unknown> = { _encrypted: true };
      for (const f of [...SEALED_STRINGS, ...SEALED_ARRAYS]) if (op.data[f] !== undefined) sealed[f] = op.data[f];
      const payload = toDb(DOCUMENT_FIELDS, sealed);
      const { error } = await getSupabase().from('documents').update(payload)
        .eq('user_id', op.userId).eq('uuid', op.documentId).not('_encrypted', 'is', true);
      if (error != null) throw error;
    }
  }
}
