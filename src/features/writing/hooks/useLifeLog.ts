import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { DocumentService } from '../../../core/services/DocumentService';
import { isUnreadableCloudList } from '../../../core/services/cloudListPartial';
import { pendingRemovalIds } from '../../../core/services/syncQueueOps';
import { LocalDocumentService } from '../../../core/services/LocalDocumentService';
import { LocalVersionService } from '../../../core/services/LocalVersionService';
import { VersionService } from '../../../core/services/VersionService';
import { Document, SessionSitting } from '../../../types';
import { useLanguage } from '../../../shared/i18n';
import { useStartOfToday } from '../../../shared/hooks/useStartOfToday';
import {
  localDocToLifeLog,
  mergeUnifiedDocuments,
  groupSessionsByDate,
  computeDailySummary,
} from '../utils/lifeLogUtils';
import { LifeLogDocument, DailySummary, SessionGroup } from '../types/lifeLog';
import { reportError } from '../../../shared/errors/reportError';
import { onDomainEvent } from '../../../core/events/domainEvents';

interface UseLifeLogReturn {
  sessionGroups: SessionGroup[];
  documents: Document[];
  unifiedDocuments: LifeLogDocument[];
  summary: DailySummary;
  loading: boolean;
  /** Список прочитан не целиком: облако или местные заметки — «Облако недоступно». */
  cloudUnknown: boolean;
  /** Аудит 06.12 Н-3: подходы не прочитались — дни письма (серия, «Сегодня») неизвестны.
   *  Отдельно от cloudUnknown: сбой локального чтения облако не обвиняет (ревью 0.11.42). */
  daysUnknown: boolean;
  refresh: () => Promise<void>;
}

export function useLifeLog(userId: string, isGuest: boolean): UseLifeLogReturn {
  // DY6-7 (приёмка 26.10, Н-5): тот же ключ владельца, что у BR-13/BR-15. Хук
  // живёт в контексте сессии и при гость → аккаунт не перемонтируется; без ключа
  // поздний ответ прежнего владельца перезаписывал чужой экран, а переход на
  // пустой id оставлял старый список наружу.
  const [data, setData] = useState<{
    owner: string;
    documents: Document[];
    unified: LifeLogDocument[];
    loading: boolean;
    cloudUnknown: boolean;
    daysUnknown: boolean;
  }>({ owner: userId, documents: [], unified: [], loading: true, cloudUnknown: false, daysUnknown: false });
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
    const isLatest = () => request === requestRef.current;
    // Ключ не двигаем: чужой владелец ещё не прочитан, и наружу должно выйти
    // «читается», а не прежний список (его прячет производный снимок ниже).
    setData(s => (s.owner === ownerAtRequest ? { ...s, loading: true, cloudUnknown: false, daysUnknown: false } : s));
    try {
      let localDocs: Awaited<ReturnType<typeof LocalDocumentService.getDocumentsByOwner>> = [];
      let didFail = false;
      try {
        localDocs = await LocalDocumentService.getDocumentsByOwner(userId);
      } catch (e) {
        reportError(e, { action: 'lifeLog/fetchLocalDocs' });
        didFail = true;
      }

      let cloudDocs: Document[] = [];
      if (!isGuest) {
        try {
          cloudDocs = await DocumentService.getUserDocuments(userId);
        } catch (e) {
          // R-2: прочитанная часть идёт в журнал, облако — «неизвестно».
          if (isUnreadableCloudList(e)) cloudDocs = e.docs;
          reportError(e, { action: 'lifeLog/fetchCloudDocs' });
          didFail = true;
        }
      }

      if (cloudDocs.length > 0) {
        try {
          const removal = await pendingRemovalIds(userId);
          cloudDocs = cloudDocs.filter(d => !removal.has(d.id));
        } catch (e) {
          reportError(e, { action: 'lifeLog/pendingRemoval' });
        }
      }

      if (!mountedRef.current) return;
      const rawUnified = isGuest
        ? localDocs.map(d => localDocToLifeLog(d, false))
        : mergeUnifiedDocuments(localDocs, cloudDocs);

      // Н-1 (дейлик 05.12): серия, столбики и «Сегодня» — по дням подходов, как у
      // профиля и архива (`loadAllSessions`), а не по одному последнему дню заметки.
      // Одна курсорная транзакция (E-7). Аудит 06.12 Н-3: не прочитались подходы —
      // дни письма неизвестны, журнал не выдаёт серию «по дню заметки» за прочитанную.
      let sittingsMap: Map<string, SessionSitting[]> | undefined;
      let sittingsFailed = false;
      // Дейлик 07.12 (Н-3): сегодняшние версии облачной заметки не прочитались — «Сегодня»
      // взял бы объём всей заметки (#101) за известное число; день письма неизвестен.
      let versionsFailed = false;
      try {
        sittingsMap = await LocalVersionService.getAllDocumentSittings(userId);
      } catch (e) {
        reportError(e, { action: 'lifeLog/fetchSittings' }, 'warning');
        sittingsFailed = true;
      }
      const startTs = startOfToday.getTime();
      const unifiedWithSittings = await Promise.all(
        rawUnified.map(async doc => {
          if (doc.localId) {
            const sittings = sittingsMap?.get(doc.localId);
            return sittings?.length ? { ...doc, sittings } : doc;
          }
          // Облачная без локальной копии: подходов на устройстве нет, версии из облака
          // нужны только сегодняшней — для «Сегодня» и столбика (дневная дельта, #101).
          if (!doc.cloudId || isGuest || doc.lastSessionAt < startTs) return doc;
          try {
            const vers = await VersionService.getVersions(userId, doc.cloudId);
            const sittings: SessionSitting[] = vers.map(v => ({
              id: v.id,
              documentId: doc.cloudId!,
              version: v.version,
              savedAt: v.savedAt ? new Date(v.savedAt).getTime() : 0,
              wordsAdded: v.wordsAdded ?? v.wordCount,
              duration: v.duration,
            }));
            return sittings.length ? { ...doc, sittings } : doc;
          } catch (e) {
            reportError(e, { action: 'lifeLog/fetchVersions' }, 'warning');
            versionsFailed = true;
            return doc;
          }
        })
      );

      if (!mountedRef.current || !isLatest()) return;
      if (ownerAtRequest !== currentOwnerRef.current) return;
      // Ход нового владельца: снимок целиком, вместе с ключом.
      setData({ owner: ownerAtRequest, documents: cloudDocs, unified: unifiedWithSittings, loading: false, cloudUnknown: didFail, daysUnknown: sittingsFailed || versionsFailed });
    } catch (e) {
      reportError(e, { action: 'lifeLog/fetchSessions' });
    } finally {
      if (mountedRef.current && isLatest() && ownerAtRequest === currentOwnerRef.current) {
        // Сбой на первом чтении нового владельца: снимок всё ещё чужой, и без
        // смены ключа наружу навсегда шло «читается». Ответа нет — пустой
        // список с пометкой «неизвестно», а не «записей нет».
        setData(s => (s.owner === ownerAtRequest
          ? { ...s, loading: false }
          : { owner: ownerAtRequest, documents: [], unified: [], loading: false, cloudUnknown: true, daysUnknown: true }));
      }
    }
  }, [userId, isGuest, startOfToday]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetch from local and cloud stores on mount/user change
    void fetchSessions();
  }, [fetchSessions]);

  // MC-4: `handleSave` обновляет лог жизни у СВОЕГО экземпляра хука, а шапка
  // письма читает другой — из-за этого счётчик серии жил до перезагрузки
  // страницы. Подписка на событие сохранения носит весть всем экземплярам.
  // Удаление (из архива, корзины) — та же весть: иначе панель держала заметку,
  // которой уже нет, пока её не откроют заново.
  useEffect(() => onDomainEvent((e) => {
    if (e.type !== 'note.saved' && e.type !== 'note.deleted') return;
    if ('userId' in e && e.userId !== undefined && e.userId !== userId) return;
    void fetchSessions();
  }), [fetchSessions, userId]);

  // BR-13: состояние ключуется владельцем — чужая строка не совпадёт с текущим
  // userId и наружу не выйдет (возврата прежнего списка при смене тоже нет:
  // данные нового владельца ещё не прочитаны). useMemo — чтобы производные
  // summary/группы не пересобирались на каждый рендер.
  const { documents, unifiedDocuments, loading, cloudUnknown, daysUnknown } = useMemo(() => (
    data.owner === userId
      ? { documents: data.documents, unifiedDocuments: data.unified, loading: data.loading, cloudUnknown: data.cloudUnknown, daysUnknown: data.daysUnknown }
      : { documents: [] as Document[], unifiedDocuments: [] as LifeLogDocument[], loading: true, cloudUnknown: false, daysUnknown: false }
  ), [data, userId]);

  const summary = useMemo(
    () => computeDailySummary(unifiedDocuments, startOfToday),
    [unifiedDocuments, startOfToday]
  );

  const sessionGroups = useMemo(
    () => groupSessionsByDate(unifiedDocuments, startOfToday, t, language),
    [unifiedDocuments, startOfToday, t, language]
  );

  return {
    sessionGroups,
    documents,
    unifiedDocuments,
    summary,
    loading,
    cloudUnknown,
    daysUnknown,
    refresh: fetchSessions,
  };
}
