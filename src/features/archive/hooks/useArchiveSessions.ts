import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { AppUser } from '../../../core/auth/types';
import { loadAllSessions, loadSessionContent, loadSessionsByIds } from '../../../core/services/UnifiedSessionLoader';
import { toDate } from '../../../core/utils/dateUtils';
import { calculateStreak } from '../../../core/utils/utils';
import { ArchiveSession } from '../types';
import {
  updateArchiveField,
  deleteArchiveSession,
  trashArchiveSession,
  restoreArchiveSession,
  emptyTrash,
  pruneExpiredTrash,
} from '../services/archiveCrud';
import { useEncryptionStore } from '../../../core/crypto/useEncryptionStore';
import { onDomainEvent } from '../../../core/events/domainEvents';
import { getActiveEditorDocumentId } from '../../../core/sync/activeEditor';
import { markPulled, pickPulledRows } from './usePulledMarks';
import { logger } from '../../../shared/errors/logger';
import { useToast } from '../../../shared/components/Toast';
import { rebuildWordCloud } from './useArchiveWordCloud';
import { withListTransition } from '../utils/listTransition';
import { reportMutationResult } from '../../../shared/mutationResult';
import { loadState, type LoadState } from '../../../shared/loadState';

// Не секунда: обычный поход в облако на медленной сети занимает 1–2 с, а замок держат дольше.
const BUSY_NOTICE_MS = 3_000;

const byNewest = (a: ArchiveSession, b: ArchiveSession) =>
  (toDate(b.createdAt)?.getTime() ?? 0) - (toDate(a.createdAt)?.getTime() ?? 0);

/**
 * Свежие строки названных заметок поверх списка. Локальная строка без облачной копии,
 * которую назвали и которой в базе больше нет (чтение удалось), уходит — так же
 * поступило бы полное чтение; данные не трогаются. С облачной копией сюда не доходит:
 * refreshRows зовёт полное чтение (дейлик 09.12 Н-4). Облачная строка (локальной копии нет) остаётся, пока
 * копия не появилась: отсутствие в локальной базе не значит, что заметки нет.
 */
function mergeRows(
  prev: ArchiveSession[],
  requested: readonly string[],
  rows: readonly ArchiveSession[],
  matched: ReadonlySet<string>,
): ArchiveSession[] {
  const req = new Set(requested);
  const fresh = new Set(rows.map(r => r.id));
  const kept = prev.filter(s => {
    if (fresh.has(s.id)) return false;
    if (s._isLocal) return !(req.has(s.id) || (s._linkedCloudId !== undefined && req.has(s._linkedCloudId)));
    return !matched.has(s.id);
  });
  return [...kept, ...rows].sort(byNewest);
}

/**
 * Дейлик 09.12 Н-2 + аудит 0.11.46: открытое превью — та же строка, что в списке; патчится
 * на каждом перечитывании (частичном и полном), иначе правка тегов из него пишет старый
 * массив поверх правки соседней вкладки.
 */
function freshPreview(p: ArchiveSession | null, rows: readonly ArchiveSession[]): ArchiveSession | null {
  if (!p) return p;
  return rows.find(r => r.id === p.id) ?? p;
}

export function useArchiveSessions(user: AppUser | null, userId: string, t: (key: string) => string) {
  const [sessions, setSessions] = useState<ArchiveSession[]>([]);
  // Итог последнего чтения отдельно от списка: список правят обработчики ниже,
  // а «не прочиталось» / «облако не ответило» / «читаем» живут здесь. Начало —
  // «читаем»: до первого чтения пустой список — не «архив пуст».
  // Повтор из состояния (error.retry, partial.retry) — перечитать через этот
  // счётчик, как в useProfileStats: замыкание на fetchSessions в рендере линтер
  // справедливо считает чтением ref.
  const [readKey, setReadKey] = useState(0);
  const retryRead = useCallback(() => setReadKey(k => k + 1), []);
  type ReadState = { status: 'loading' } | { status: 'error' } | { status: 'done'; cloudFailed: boolean; daysUnknown: boolean };
  const [read, setReadState] = useState<ReadState>({ status: 'loading' });
  // Итог чтения для очереди ниже: она идёт между рендерами, состояние ей не видно.
  const readDoneRef = useRef(false);
  const setRead = useCallback((v: ReadState) => {
    readDoneRef.current = v.status === 'done';
    setReadState(v);
  }, []);
  const [previewSession, setPreviewSession] = useState<ArchiveSession | null>(null);
  const mountedRef = useRef(true);
  // Полное чтение и обновления строк идут по одному: позже начатое и кладёт позже —
  // опоздавший снимок не затирает свежий (дейлик 07.12 Н-1), своя правка не
  // откатывается (Н-2 06.12). ponytail: одна очередь на хук; ждут друг друга
  // миллисекунды локальной базы, полное чтение — один раз при открытии.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueue = useCallback((job: () => Promise<void>): Promise<void> => {
    const next = queueRef.current.then(job, job);
    queueRef.current = next.catch(() => { /* намеренно: сбой задачи сообщает она сама */ });
    return next;
  }, []);
  const isVaultUnlocked = useEncryptionStore(s => s.isVaultUnlocked);
  const prevVaultUnlockedRef = useRef(isVaultUnlocked);
  const { showToast } = useToast();

  // Безымянные облачные заметки (не больше 10) — догрузить текст для превью и
  // выведенного заголовка.
  const hydrateUntitledCloud = useCallback((list: ArchiveSession[]) => {
    if (!user) return;
    const untitledCloudNotes = list.filter(s =>
      !s._isLocal && s._contentNotLoaded && !s.title?.trim() && !s._locked && !s._decryptionError
    ).slice(0, 10);
    if (untitledCloudNotes.length === 0) return;
    void (async () => {
      for (const item of untitledCloudNotes) {
        if (!mountedRef.current) break;
        try {
          const flags = await loadSessionContent(user.uid, item.id, item.wordCount);
          if (!mountedRef.current) break;
          if (flags._locked) {
            flags._contentNotLoaded = true;
          }
          setSessions(prev => prev.map(s => s.id === item.id ? { ...s, ...flags } : s));
        } catch {
          // Non-critical background preview hydration
        }
      }
    })();
  }, [user]);

  const fetchSessions = useCallback(() => {
    // «Читаем» — сразу; обновления строк до конца полного чтения не нужны: оно прочитает
    // базу после них.
    setRead({ status: 'loading' });
    return enqueue(async () => {
      try {
        const result = await loadAllSessions(userId, user, { withContent: true });
        if (!mountedRef.current) return;
        const { remainingSessions } = await pruneExpiredTrash(result.sessions as ArchiveSession[], userId);
        if (!mountedRef.current) return;
        setSessions(remainingSessions);
        setPreviewSession(p => freshPreview(p, remainingSessions));
        setRead({ status: 'done', cloudFailed: result.cloudLoadFailed, daysUnknown: result.daysUnknown });

        hydrateUntitledCloud(remainingSessions);
      } catch (err) {
        if (!mountedRef.current) return;
        logger.error('archive', 'Archive load error', { error: String(err) });
        setRead({ status: 'error' });
      }
    });
  }, [userId, user, hydrateUntitledCloud, enqueue, setRead]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetching when user/credentials change
    void fetchSessions();
  }, [fetchSessions, readKey]);

  // Список и превью для подсветки пришедшего — замыканию очереди состояние не видно.
  const latestRef = useRef({ sessions, previewSession });
  useEffect(() => { latestRef.current = { sessions, previewSession }; });

  // Строки, которые не перечитались (сбой чтения базы), — едут со следующим
  // обновлением: забор их больше не назовёт.
  const unreadIdsRef = useRef(new Set<string>());

  /**
   * Перечитать строки названных заметок из локальной базы (облако не читается: забор
   * и свои действия кладут изменения туда раньше). `pulled` — пришли с другого
   * устройства: подсветить.
   */
  const refreshRows = useCallback((ids: readonly string[], pulled: boolean) => enqueue(async () => {
    if (!mountedRef.current) return;
    const want = [...new Set([...ids, ...unreadIdsRef.current])];
    // Полного чтения ещё нет или оно упало — его повтор прочитает базу целиком.
    if (!readDoneRef.current) { for (const id of want) unreadIdsRef.current.add(id); return; }
    let found: Awaited<ReturnType<typeof loadSessionsByIds>>;
    try {
      found = await loadSessionsByIds(userId, user, want);
    } catch (err) {
      logger.warn('archive', 'Archive rows refresh failed', { error: String(err) });
      for (const id of want) unreadIdsRef.current.add(id);
      return;
    }
    if (!mountedRef.current) return;
    for (const id of want) unreadIdsRef.current.delete(id);
    const rows = found.rows as ArchiveSession[];
    const before = latestRef.current;
    // Дейлик 09.12 Н-4: локальной строки с облачной копией больше нет в базе («Убрать
    // локальную копию» в соседней вкладке) — заметка цела в облаке, а облако здесь не
    // читается. Отсутствие в базе — не «заметки нет»: полное чтение покажет облачную строку.
    if (before.sessions.some(s => s._isLocal && s._linkedCloudId !== undefined && want.includes(s.id) && !found.matched.has(s.id))) {
      void fetchSessions();
      return;
    }
    setSessions(prev => mergeRows(prev, want, rows, found.matched));
    setPreviewSession(p => freshPreview(p, rows));
    // Ревью 0.11.45: подходы строки не прочитались — дни письма неизвестны (плашка, без серии),
    // а не «день заметки» молча.
    if (found.daysUnknown) setReadState(prev => (prev.status === 'done' ? { ...prev, daysUnknown: true } : prev));
    // MV-6b: что именно пришло — коротко подсвечивается.
    if (pulled) markPulled(pickPulledRows([...ids], before.sessions, rows, [before.previewSession?.id, getActiveEditorDocumentId()]));
  }), [userId, user, enqueue, fetchSessions]);

  // MV-6a: забор применил заметки с другого устройства (в этой вкладке или в
  // соседней — канал в domainEvents) — их строки перечитываются тихо: без «читаем» и
  // без скелета. Забор без id (старый путь: флаг выключен или сервер без `rev`) —
  // полное чтение.
  useEffect(() => onDomainEvent(e => {
    if (e.type !== 'sync.notesPulled' || e.userId !== userId) return;
    if (e.ids) void refreshRows(e.ids, true);
    else void fetchSessions();
  }), [userId, refreshRows, fetchSessions]);

  // Дейлик 08.12 Н-2: свои правки соседней вкладки (теги, название, корзина) лежат в общей
  // базе, но событием сюда не приходят — без перечитывания правка тегов здесь писала бы
  // старый массив поверх. Возврат во вкладку перечитывает строки списка из локальной базы
  // (облако не читается). ponytail: весь список на каждый возврат; новые заметки соседней
  // вкладки — со следующим полным чтением. Обе вкладки видны разом (два окна) — не ловит.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const ids = latestRef.current.sessions.map(s => s.id);
      if (ids.length > 0) void refreshRows(ids, false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshRows]);

  useEffect(() => {
    if (isVaultUnlocked && !prevVaultUnlockedRef.current) {
      void fetchSessions();
    }
    prevVaultUnlockedRef.current = isVaultUnlocked;
  }, [isVaultUnlocked, fetchSessions]);

  // Opening a cloud-only note is where its text is finally fetched: the list
  // skips that read for every note, so without this the preview shows a note
  // that is intact in the cloud as blank.
  const openPreview = useCallback(async (session: ArchiveSession) => {
    setPreviewSession(session);
    // Дейлик 19.11: прошлое чтение текста сорвалось — открытие перечитывает.
    if ((!session._contentNotLoaded && !session._contentError) || !user) return;
    const flags = await loadSessionContent(user.uid, session.id, session.wordCount);
    if (!mountedRef.current) return;
    setSessions(prev => prev.map(s => s.id === session.id ? { ...s, ...flags } : s));
    setPreviewSession(prev => prev && prev.id === session.id ? { ...prev, ...flags } : prev);
  }, [user]);

  const updateSession = (id: string, patch: Partial<ArchiveSession>) => {
    setSessions(prev => prev.map(s => s.id === id ? { ...s, ...patch } : s));
    setPreviewSession(prev => prev && prev.id === id ? { ...prev, ...patch } : prev);
  };

  // DA-7.2 (аудитор 27.11): удаление и восстановление ждут замка строки до минуты
  // (StorageService.withCloudRowLock) — кнопка молча «висела». Дольше трёх секунд —
  // говорим, что ждём.
  const withBusyNotice = async <T,>(work: Promise<T>): Promise<T> => {
    const timer = setTimeout(() => showToast(t('archive_busy_waiting'), 'info'), BUSY_NOTICE_MS);
    try {
      return await work;
    } finally {
      clearTimeout(timer);
    }
  };

  const handleTrashSession = async (s: ArchiveSession) => {
    try {
      const now = Date.now();
      const res = await withBusyNotice(trashArchiveSession(s, userId));
      // MV-7: строка уходит, соседи съезжаются; превью закрывается тем же коммитом.
      withListTransition(() => {
        setSessions(prev => prev.map(x => x.id === s.id ? { ...x, trashedAt: now } : x));
        if (previewSession?.id === s.id) setPreviewSession(null);
      });
      // Строка — как в базе: забор, прочитавший её до нашей записи, не вернёт старое.
      void refreshRows([s.id], false);
      if (res.cloudSynced) {
        showToast(t('archive_trash_moved'), 'success');
      } else {
        showToast(t('delete_local_only_queued'), 'warning');
      }
      void rebuildWordCloud(userId).catch(() => { /* non-critical */ });
    } catch (e) {
      logger.error('archive', 'Failed to trash session', { error: String(e) });
      showToast(t('error_delete_failed'), 'error');
    }
  };

  const handleRestoreSession = async (s: ArchiveSession) => {
    try {
      // Локальная копия восстановлена; облако не ответило — задача в очереди, и это
      // предупреждение, а не «восстановлено» (как у корзины выше).
      const res = await withBusyNotice(restoreArchiveSession(s, userId));
      withListTransition(() => {
        setSessions(prev => prev.map(x => x.id === s.id ? { ...x, trashedAt: undefined } : x));
        if (previewSession?.id === s.id) setPreviewSession(null);
      });
      void refreshRows([s.id], false);
      if (res.cloudSynced) showToast(t('archive_trash_restored'), 'success');
      else showToast(t('archive_trash_restored_local_only'), 'warning');
      void rebuildWordCloud(userId).catch(() => { /* non-critical */ });
    } catch (e) {
      logger.error('archive', 'Failed to restore session', { error: String(e) });
      showToast(t('error_generic_action'), 'error');
    }
  };

  const handlePermanentDeleteSession = async (s: ArchiveSession) => {
    try {
      const res = await withBusyNotice(deleteArchiveSession(s, userId));
      if (res.reason === 'restored') {
        // Дейлик 29.11 (Н-1): заметку тем временем восстановили — она жива, уходит из корзины.
        withListTransition(() => setSessions(prev => prev.map(x => (x.id === s.id ? { ...x, trashedAt: undefined } : x))));
        void refreshRows([s.id], false);
        showToast(t('archive_delete_restored_meanwhile'), 'info');
        return;
      }
      if (res.reason === 'unreadable') {
        showToast(t('error_delete_failed'), 'error');
        return;
      }
      if (res.reason === 'cloud_unreadable') {
        showToast(t('archive_delete_needs_cloud'), 'warning');
        return;
      }
      if (!res.applied) {
        showToast(t('delete_not_applied_uploading'), 'warning');
        return;
      }
      withListTransition(() => {
        setSessions(prev => prev.filter(x => x.id !== s.id));
        if (previewSession?.id === s.id) setPreviewSession(null);
      });
      if (res.cloudSynced && res.derivativesOk !== false) {
        showToast(t('session_deleted'), 'success');
      } else if (!res.cloudSynced) {
        showToast(t('delete_local_only_queued'), 'warning');
      } else {
        showToast(t('session_deleted_partial'), 'warning');
      }
      void rebuildWordCloud(userId).catch(() => { /* non-critical */ });
    } catch (e) {
      logger.error('archive', 'Failed to delete session permanently', { error: String(e) });
      showToast(t('error_delete_failed'), 'error');
    }
  };

  const handleEmptyTrash = async (trashed: ArchiveSession[]) => {
    try {
      const { failCount, cloudPending, deletedIds, restoredIds } = await emptyTrash(trashed, userId);
      const gone = new Set(deletedIds);
      const restored = new Set(restoredIds);
      // DA-6: восстановленная тем временем заметка уходит из корзины на экране, а не из архива.
      setSessions(prev => prev.filter(x => !gone.has(x.id)).map(x => (restored.has(x.id) ? { ...x, trashedAt: undefined } : x)));
      if (restoredIds.length > 0) void refreshRows(restoredIds, false);
      // N-50: «корзина очищена» — только если действительно очищена.
      if (failCount > 0) showToast(t('archive_trash_partial').replace('{count}', String(failCount)), 'error');
      else if (cloudPending > 0) showToast(t('delete_local_only_queued'), 'warning');
      else showToast(t('archive_trash_cleared'), 'success');
      void rebuildWordCloud(userId).catch(() => { /* non-critical */ });
    } catch (e) {
      logger.error('archive', 'Failed to empty trash', { error: String(e) });
      showToast(t('error_delete_failed'), 'error');
    }
  };

  const handleDeleteSession = handleTrashSession;

  const handleFieldUpdate = async (
    session: ArchiveSession,
    field: 'tags' | 'title' | 'date' | 'labelId',
    value: string[] | string | Date | undefined
  ) => {
    try {
      const result = await updateArchiveField(session, field, value, user, userId);
      const patch: Partial<ArchiveSession> = {};
      if (field === 'tags' && Array.isArray(value)) patch.tags = value;
      else if (field === 'title' && typeof value === 'string') patch.title = value;
      else if (field === 'date' && value instanceof Date) {
        patch.createdAt = value;
        patch.sessionStartTime = value.getTime();
      } else if (field === 'labelId' && (typeof value === 'string' || value === undefined)) {
        patch.labelId = value;
      }
      updateSession(session.id, patch);
      // Строка — как в базе: тихое обновление, прочитавшее её до нашей записи, не
      // вернёт прежние теги (их следующая правка записала бы целиком).
      void refreshRows([session.id], false);
      reportMutationResult({ showToast, t }, result, { successText: null });
    } catch (e) {
      logger.error('archive', `Failed to update ${field}`, { error: String(e) });
      showToast(t('error_generic_action'), 'error');
    }
  };

  const handleTagsChange = (session: ArchiveSession, newTags: string[]) =>
    handleFieldUpdate(session, 'tags', newTags);

  const handleTitleChange = (session: ArchiveSession, newTitle: string) =>
    handleFieldUpdate(session, 'title', newTitle);

  const handleDateChange = (session: ArchiveSession, newDate: Date) =>
    handleFieldUpdate(session, 'date', newDate);

  const handleLabelChange = (session: ArchiveSession, labelId: string | undefined) =>
    handleFieldUpdate(session, 'labelId', labelId);

  // Весь архив (и заметки, и корзина) одним состоянием; вкладки берут срез
  // через mapLoadState. Перечитывание держит прошлый список (stale), а не
  // меняет его на скелет при каждой правке.
  const listState = useMemo<LoadState<ArchiveSession[]>>(() => {
    const retry = retryRead;
    const stale = sessions.length > 0 ? sessions : undefined;
    if (read.status === 'loading') return loadState.loading(stale);
    if (read.status === 'error') return loadState.error(retry, stale);
    return loadState.settled(sessions, list => list.length === 0, read.cloudFailed ? { retry } : null);
  }, [read, sessions, retryRead]);

  // WD-1: подходы не прочитались ни разом, ни по одной — список полный, а дни письма
  // нет (своя плашка: облако тут ни при чём). Серия — только по полному ответу,
  // как на главном и в профиле.
  const daysUnknown = read.status === 'done' && read.daysUnknown;
  const daysKnown = read.status === 'done' && !read.cloudFailed && !read.daysUnknown;
  const streakOf = useCallback((list: ArchiveSession[]) => (daysKnown ? calculateStreak(list) : null), [daysKnown]);

  const activeSessions = sessions.filter(s => !s.trashedAt);
  const trashedSessions = sessions.filter(s => !!s.trashedAt);

  return {
    sessions, activeSessions, trashedSessions, listState, fetchSessions, daysUnknown, streakOf,
    handleDeleteSession, handleTrashSession, handleRestoreSession, handlePermanentDeleteSession, handleEmptyTrash,
    handleTagsChange, handleTitleChange, handleDateChange, handleLabelChange,
    previewSession, setPreviewSession, openPreview,
  };
}
