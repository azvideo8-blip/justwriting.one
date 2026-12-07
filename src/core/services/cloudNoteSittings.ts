import type { SessionSitting } from '../../types';
import { VersionService } from './VersionService';

/**
 * Подходы облачной заметки без локальной копии — из её облачных версий. Общий шаг
 * журнала главного (`useLifeLog`) и профиля/архива (`loadAllSessions`): «Сегодня»,
 * столбик и тепловая карта считают день и слова одинаково (дневная дельта, #101;
 * дейлик 07.12, подозрение 3). Сбой чтения — исключение.
 */
export async function cloudNoteSittings(userId: string, cloudId: string): Promise<SessionSitting[]> {
  const vers = await VersionService.getVersions(userId, cloudId);
  return vers.map(v => ({
    id: v.id,
    documentId: cloudId,
    version: v.version,
    savedAt: v.savedAt ? new Date(v.savedAt).getTime() : 0,
    wordsAdded: v.wordsAdded ?? v.wordCount,
    duration: v.duration,
  }));
}
