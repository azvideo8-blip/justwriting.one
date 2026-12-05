import { useMemo } from 'react';
import { format } from 'date-fns';
import { ArchiveSession } from '../types';

/**
 * Одна заметка — одна строка под днём последней правки. Н-2 (дейлик 05.12): при
 * выбранном дне фильтр (`getSessionDates`) пропускает заметки, писанные в этот
 * день, — они и стоят под ним, а не под датой последней правки.
 */
export function useArchiveGrouping(filteredSessions: ArchiveSession[], selectedDate?: Date | null) {
  const groupedSessions = useMemo(() => {
    return filteredSessions.reduce((acc, session) => {
      const d = selectedDate ?? (session.sessionStartTime ? new Date(session.sessionStartTime) : (session.createdAt instanceof Date ? session.createdAt : null));
      if (d == null) return acc;
      const dateKey = format(d, 'yyyy-MM-dd');
      let group = acc[dateKey];
      if (!group) {
        group = [];
        acc[dateKey] = group;
      }
      group.push(session);
      return acc;
    }, {} as Record<string, ArchiveSession[]>);
  }, [filteredSessions, selectedDate]);

  const sortedDates = useMemo(() => Object.keys(groupedSessions).sort((a, b) => new Date(b).getTime() - new Date(a).getTime()), [groupedSessions]);

  return { groupedSessions, sortedDates };
}
