import { Session } from '../../../types';
import { LocalDocument } from '../../../core/storage/localDb';
import { getSessionDate } from '../../../core/utils/utils';
import { wordsByDay, secondsByDay } from '../../../core/utils/writingDays';
import { LifeLogDocument, SessionGroup } from '../types/lifeLog';

export function localDocToLifeLog(d: LocalDocument, hasCloud: boolean): LifeLogDocument {
  return {
    localId: d.id,
    cloudId: d.linkedCloudId || undefined,
    title: d.title,
    totalWords: d.totalWords,
    totalDuration: d.totalDuration,
    currentVersion: d.currentVersion,
    sessionsCount: d.sessionsCount,
    firstSessionAt: d.firstSessionAt,
    lastSessionAt: d.lastSessionAt,
    tags: d.tags,
    labelId: d.labelId ?? undefined,
    storage: { local: true, cloud: hasCloud },
    mood: d.mood,
  };
}

export function groupSessionsByDate(
  docSessions: Session[],
  startOfToday: Date,
  t: (key: string) => string,
  language: string
): SessionGroup[] {
  const groups = new Map<string, SessionGroup>();
  const yesterday = new Date(startOfToday);
  yesterday.setDate(yesterday.getDate() - 1);

  docSessions.forEach(entry => {
    const date = getSessionDate(entry);
    if (!date) return;

    const sessionDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const key = sessionDay.toISOString();

    if (!groups.has(key)) {
      let label: string;
      if (sessionDay.getTime() === startOfToday.getTime()) {
        label = t('lifelog_group_today');
      } else if (sessionDay.getTime() === yesterday.getTime()) {
        label = t('lifelog_group_yesterday');
      } else {
        label = date.toLocaleDateString(language, {
          day: 'numeric',
          month: 'long',
        });
      }
      groups.set(key, { label, date: sessionDay, sessions: [] });
    }

    const existing = groups.get(key);
    if (existing) {
      existing.sessions.push(entry);
    }
  });

  return Array.from(groups.values())
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

/**
 * «Сегодня N слов / минут» — из тех же дней письма, что столбики «7 дней» и серия
 * (`wordsByDay`/`secondsByDay` по тем же сессиям): у заметки с подходами — подходы
 * сегодня, без подходов — день заметки. Аудит 06.12 Н-1: прежний счёт по
 * `lastSessionAt` давал «Сегодня 0» при живом столбике у перенесённой заметки.
 */
export function computeDailySummary(
  sessions: Session[],
  startOfToday: Date
): { totalWords: number; totalMinutes: number } {
  const key = startOfToday.toDateString();
  const seconds = secondsByDay(sessions, d => d.toDateString())[key] ?? 0;
  return {
    totalWords: wordsByDay(sessions, d => d.toDateString())[key] ?? 0,
    totalMinutes: Math.round(seconds / 60),
  };
}
