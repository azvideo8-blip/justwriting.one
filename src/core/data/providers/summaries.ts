import { getSupabase } from '../../supabase/client';
import { ProviderRecord } from '../types';
import { AI_SUMMARY_FIELDS, AI_SUMMARY_REV, toDb, fromDb } from './fields';
import { pageAll, ownRows, ownRow } from './pageAll';
import { withStamp } from './localStore';

export async function getSummary(userId: string, documentId: string): Promise<ProviderRecord | null> {
  const { data, error } = await getSupabase()
    .from('ai_summaries')
    .select('*')
    .eq('user_id', userId)
    .eq('document_id', documentId)
    .maybeSingle();
  if (error != null) throw error;
  if (!ownRow(data, userId)) return null;
  return fromDb(AI_SUMMARY_REV, data);
}

export async function saveSummary(userId: string, documentId: string, data: ProviderRecord): Promise<void> {
  const payload = toDb(AI_SUMMARY_FIELDS, { ...data, userId, documentId });
  const { error } = await getSupabase()
    .from('ai_summaries')
    .upsert(payload);
  if (error != null) throw error;
}

/** Аудит 03.12 правило 5 Н-1 (соседи): перешифровка пишет строку, только если она не
 *  менялась с прочтения — серверная отметка в окне [stampedAt, stampedAt+1 мс), как у
 *  saveLocalStoreRecordIfUnstamped. Удалённую за время прохода не воскрешает, новую
 *  версию другого устройства не затирает. false — строка изменилась или исчезла. */
export async function sealSummaryIfStamped(userId: string, documentId: string, data: ProviderRecord, stampedAt: number): Promise<boolean> {
  const payload = toDb(AI_SUMMARY_FIELDS, { ...data, userId, documentId });
  delete payload.stamped_at;
  const { data: rows, error } = await getSupabase()
    .from('ai_summaries')
    .update(payload)
    .eq('user_id', userId)
    .eq('document_id', documentId)
    .gte('stamped_at', new Date(stampedAt).toISOString())
    .lt('stamped_at', new Date(stampedAt + 1).toISOString())
    .select('document_id');
  if (error != null) throw error;
  return Array.isArray(rows) && rows.length > 0;
}

export async function deleteSummary(userId: string, documentId: string): Promise<void> {
  const { error } = await getSupabase()
    .from('ai_summaries')
    .delete()
    .eq('user_id', userId)
    .eq('document_id', documentId);
  if (error != null) throw error;
}

/** S-46: только номера заметок — для сверки с живыми заметками, без тел. */
export async function listSummaryDocumentIds(userId: string): Promise<string[]> {
  const rows = await pageAll((from, to) =>
    getSupabase()
      .from('ai_summaries')
      .select('document_id, user_id')
      .eq('user_id', userId)
      .order('document_id', { ascending: true })
      .range(from, to),
  );
  return ownRows(rows, userId).map(r => String(r.document_id));
}

export async function deleteAllSummaries(userId: string): Promise<void> {
  const { error } = await getSupabase()
    .from('ai_summaries')
    .delete()
    .eq('user_id', userId);
  if (error != null) throw error;
}

export async function getUserSummaries(userId: string, sinceMs?: number): Promise<ProviderRecord[]> {
  const allRows = await pageAll((from, to) => {
    let q = getSupabase()
      .from('ai_summaries')
      .select('*')
      .eq('user_id', userId);
    // 0049: серверная отметка, не processed_at с часов автора (класс S0-6).
    if (sinceMs !== undefined) q = q.gt('stamped_at', new Date(Math.floor(sinceMs)).toISOString());
    return q.order('document_id', { ascending: true }).range(from, to);
  });
  return ownRows(allRows, userId).map(row => withStamp(fromDb(AI_SUMMARY_REV, row as Record<string, unknown>), row));
}

/** Число сводок в облаке — head-запросом: тела нет, сервер отвечает одним
 *  числом в заголовке. Считать длиной `getUserSummaries` нельзя: это
 *  выкачивание всего архива ради одного числа (drift-1). */
export async function countSummaries(userId: string): Promise<number> {
  const { count, error } = await getSupabase()
    .from('ai_summaries')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (error != null) throw error;
  // «Нет ответа» — не ноль: по нулю панель сказала бы «в облаке пусто».
  if (count == null) throw new Error('COUNT_UNAVAILABLE: ai_summaries');
  return count;
}
