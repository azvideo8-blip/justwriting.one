import { getSupabase } from '../supabase/client';

/**
 * 0049: голова изменений аккаунта одним запросом — отпечаток (строка) из
 * максимальных серверных отметок заметок, версий, ИИ-сторов, разборов и векторов.
 * Сбой (в том числе сервер без 0049) — исключение: «нет ответа» не значит
 * «ничего не изменилось», вызывающий забирает как раньше.
 */
export async function fetchSyncHead(): Promise<string> {
  const { data, error } = await getSupabase().rpc('sync_head');
  if (error) throw error;
  if (data === null || typeof data !== 'object') throw new Error('sync_head: пустой ответ');
  return JSON.stringify(data);
}
