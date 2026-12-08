import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Session } from '../../../types';
import { useLanguage } from '../../../shared/i18n';
import { useStartOfToday } from '../../../shared/hooks/useStartOfToday';
import { groupSessionsByDate, computeDailySummary } from '../utils/lifeLogUtils';
import { DailySummary, SessionGroup } from '../types/lifeLog';
import { reportError } from '../../../shared/errors/reportError';
import { onDomainEvent } from '../../../core/events/domainEvents';

interface UseLifeLogReturn {
  /** Журнал: заметки вне корзины под днём последней правки. */
  sessionGroups: SessionGroup[];
  /**
   * Заметки для счёта дней письма — серия, «Сегодня», столбики, «+1». `null` — журнал
   * не прочитан целиком (облако, подходы или версии не ответили): чисел нет, а не ноль.
   * WD-1: тип заставляет каждый экран решить, что показать без ответа.
   */
  writingDays: Session[] | null;
  summary: DailySummary | null;
  loading: boolean;
  /** Список прочитан не целиком: облако или местные заметки — «Облако недоступно». */
  cloudUnknown: boolean;
  /** Подходы или версии не прочитались — дни письма неизвестны (облако не обвиняется). */
  daysUnknown: boolean;
  refresh: () => Promise<void>;
}

interface LifeLogData {
  owner: string;
  sessions: Session[];
  /** Последний ответ прочитан целиком — числам можно верить. */
  known: boolean;
  loading: boolean;
  cloudUnknown: boolean;
  daysUnknown: boolean;
}

export function useLifeLog(userId: string, isGuest: boolean): UseLifeLogReturn {
  // DY6-7 (приёмка 26.10, Н-5): тот же ключ владельца, что у BR-13/BR-15. Хук
  // живёт в контексте сессии и при гость → аккаунт не перемонтируется; без ключа
  // поздний ответ прежнего владельца перезаписывал чужой экран, а переход на
  // пустой id оставлял старый список наружу.
  const [data, setData] = useState<LifeLogData>({ owner: userId, sessions: [], known: false, loading: true, cloudUnknown: false, daysUnknown: false });
  const { t, language } = useLanguage();
  const mountedRef = useRef(true);
  // DY6-7: поздний ответ сверяется с НАСТОЯЩИМ владельцем — замыкание fetch
  // видит свой userId и подмены бы не заметило.
  const currentOwnerRef = useRef(userId);
  useEffect(() => { currentOwnerRef.current = userId; }, [userId]);
  const startOfToday = useStartOfToday();

  // Аудит 06.12 П-2: номер запроса. Загрузка при открытии могла ответить позже
  // перечитки после сохранения и вернуть журнал без только что сохранённой заметки.
  const requestRef = useRef(0);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const fetchSessions = useCallback(async () => {
    const ownerAtRequest = userId;
    const request = ++requestRef.current;
    const current = () => mountedRef.current && request === requestRef.current && ownerAtRequest === currentOwnerRef.current;
    // Ключ не двигаем: чужой владелец ещё не прочитан, и наружу должно выйти
    // «читается», а не прежний список (его прячет производный снимок ниже). Свой —
    // прежние числа держатся до ответа (столбики не мигают при перечитке, ревью 0.11.44).
    setData(s => (s.owner === ownerAtRequest ? { ...s, loading: true } : s));
    try {
      // WD-1 (разбор 07.12): тот же загрузчик, что у профиля и архива, — одна склейка
      // локальных и облачных, одна корзина, одни подходы и один ответ «неизвестно».
      // Раньше здесь был свой — и расходился с профилем четыре круга (0.11.41–44).
      // Лениво: загрузчик тянет VersionService и др. — не в стартовый кусок.
      const { loadAllSessions } = await import('../../../core/services/UnifiedSessionLoader');
      const result = await loadAllSessions(userId, isGuest ? null : { uid: userId });
      if (!current()) return;
      // Журнал текста не показывает. Флаг «текст не читан» у локальной строки
      // продолжение заметки принимает за облачную (useWritingActions) — снимаем.
      const sessions = result.sessions.map(s => (s._isLocal && s._contentNotLoaded ? { ...s, _contentNotLoaded: undefined } : s));
      setData({
        owner: ownerAtRequest, sessions, loading: false,
        known: !result.cloudLoadFailed && !result.daysUnknown,
        cloudUnknown: result.cloudLoadFailed, daysUnknown: result.daysUnknown,
      });
    } catch (e) {
      reportError(e, { action: 'lifeLog/fetchSessions' });
      if (!current()) return;
      // Не прочиталось (локальная база) — «неизвестно», а не «записей нет»: прежний
      // список остаётся, числа уходят в «—».
      setData(s => (s.owner === ownerAtRequest
        ? { ...s, loading: false, known: false, cloudUnknown: true, daysUnknown: true }
        : { owner: ownerAtRequest, sessions: [], loading: false, known: false, cloudUnknown: true, daysUnknown: true }));
    }
  }, [userId, isGuest]);

  // Смена дня (`startOfToday`) — перечитать: версии сегодняшней облачной заметки
  // загрузчик берёт по «сегодня» на момент чтения.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetch from local and cloud stores on mount/user/day change
    void fetchSessions();
  }, [fetchSessions, startOfToday]);

  // MC-4: `handleSave` обновляет лог жизни у СВОЕГО экземпляра хука, а шапка
  // письма читает другой — из-за этого счётчик серии жил до перезагрузки
  // страницы. Подписка на событие сохранения носит весть всем экземплярам.
  // Удаление и корзина (из архива) — та же весть: иначе панель держала заметку,
  // которой уже нет, пока её не откроют заново.
  useEffect(() => onDomainEvent((e) => {
    if (e.type !== 'note.saved' && e.type !== 'note.deleted' && e.type !== 'note.trashed' && e.type !== 'note.restored') return;
    if ('userId' in e && e.userId !== undefined && e.userId !== userId) return;
    void fetchSessions();
  }), [fetchSessions, userId]);

  // BR-13: состояние ключуется владельцем — чужая строка не совпадёт с текущим
  // userId и наружу не выйдет (возврата прежнего списка при смене тоже нет:
  // данные нового владельца ещё не прочитаны).
  const mine = data.owner === userId;
  const sessions = mine ? data.sessions : null;
  const writingDays = mine && data.known ? data.sessions : null;

  const summary = useMemo(
    () => (writingDays ? computeDailySummary(writingDays, startOfToday) : null),
    [writingDays, startOfToday]
  );

  const sessionGroups = useMemo(
    () => groupSessionsByDate((sessions ?? []).filter(s => !s.trashedAt), startOfToday, t, language),
    [sessions, startOfToday, t, language]
  );

  return {
    sessionGroups,
    writingDays,
    summary,
    loading: mine ? data.loading : true,
    cloudUnknown: mine && data.cloudUnknown,
    daysUnknown: mine && data.daysUnknown,
    refresh: fetchSessions,
  };
}
