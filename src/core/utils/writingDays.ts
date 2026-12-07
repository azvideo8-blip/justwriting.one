import { Session } from '../../types';
import { toDate } from './dateUtils';
import { getSessionDate } from './utils';

// Отдельно от utils.ts: нужны только ленивым экранам (профиль, архив, журнал), а
// utils.ts лежит в стартовом чанке (бюджет MAX_INDEX_GZ, 0.11.41).

/**
 * Моменты письма заметки: время каждого подхода, без подходов — время заметки.
 * Источник часа активности (ритм, «обычный час»), как `getSessionDates` — дня.
 */
export function getSittingTimes(session: Session): Date[] {
  const out: Date[] = [];
  if (session.trashedAt) return out; // корзина — не письмо (как getSessionDates)
  for (const sitting of session.sittings ?? []) {
    const ts = sitting.savedAt || sitting.sessionStartedAt;
    const d = ts ? new Date(ts) : null;
    if (d && !isNaN(d.getTime())) out.push(d);
  }
  if (out.length > 0) return out;
  const own = session.sessionStartTime ? new Date(session.sessionStartTime) : toDate(session.createdAt);
  return own && !isNaN(own.getTime()) ? [own] : [];
}

/** Подход или заметка без подходов → значение в день письма (общий обход для слов и минут). */
function byDay(
  sessions: Session[],
  key: (d: Date) => string,
  fromSitting: (s: NonNullable<Session['sittings']>[number]) => number,
  fromNote: (s: Session) => number,
): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (d: Date, n: number) => { const k = key(d); out[k] = (out[k] || 0) + n; };
  for (const s of sessions) {
    if (s.trashedAt) continue; // корзина — не письмо (как getSessionDates)
    if (s.sittings && s.sittings.length > 0) {
      for (const sitting of s.sittings) {
        const ts = sitting.savedAt || sitting.sessionStartedAt;
        if (!ts) continue;
        const d = new Date(ts);
        if (!isNaN(d.getTime())) add(d, fromSitting(sitting));
      }
    } else {
      const d = getSessionDate(s);
      if (d) add(d, fromNote(s));
    }
  }
  return out;
}

/**
 * Слова по дням письма: у заметки с подходами — `wordsAdded` каждого подхода в его
 * день, без подходов — дневная дельта (не объём заметки: правка 10k-заметки на
 * слово не красит день десятью тысячами, #101) в день заметки. `key` — формат
 * ключа экрана (`toDateString`, `yyyy-MM-dd`).
 */
export function wordsByDay(sessions: Session[], key: (d: Date) => string): Record<string, number> {
  return byDay(sessions, key, st => st.wordsAdded ?? 0, s => s.sessionWordsAdded || s.wordCount || 0);
}

/** Секунды письма по дням — тот же обход, что у `wordsByDay` (итог «Сегодня» = столбик). */
export function secondsByDay(sessions: Session[], key: (d: Date) => string): Record<string, number> {
  return byDay(sessions, key, st => st.duration ?? 0, s => s.duration || 0);
}
