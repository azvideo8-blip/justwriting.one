import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { AppUser } from '../../../core/auth/types';
import { loadAllSessions, loadSessionContent } from '../../../core/services/UnifiedSessionLoader';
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
  const [read, setRead] = useState<{ status: 'loading' } | { status: 'error' } | { status: 'done'; cloudFailed: boolean }>({ status: 'loading' });
  const [previewSession, setPreviewSession] = useState<ArchiveSession | null>(null);
  const mountedRef = useRef(true);
  const isVaultUnlocked = useEncryptionStore(s => s.isVaultUnlocked);
  const prevVaultUnlockedRef = useRef(isVaultUnlocked);
  const { showToast } = useToast();

  // Безымянные облачные заметки (не больше 10) — догрузить текст для превью и
  // выведенного заголовка. Зовут и полное, и тихое чтение (MV-6a): без этого тихое
  // перечитывание после забора возвращало им «только в облаке».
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
          const flags = await loadSessionContent(user.uid, item.id);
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

  const fetchSessions = useCallback(async () => {
    setRead(prev => (prev.status === 'loading' ? prev : { status: 'loading' }));

    try {
      const result = await loadAllSessions(userId, user, { withContent: true });
      if (!mountedRef.current) return;
      const { remainingSessions } = await pruneExpiredTrash(result.sessions as ArchiveSession[], userId);
      if (!mountedRef.current) return;
      setSessions(remainingSessions);
      setRead({ status: 'done', cloudFailed: result.cloudLoadFailed });

      hydrateUntitledCloud(remainingSessions);
    } catch (err) {
      if (!mountedRef.current) return;
      logger.error('archive', 'Archive load error', { error: String(err) });
      setRead({ status: 'error' });
    }
  }, [userId, user, hydrateUntitledCloud]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async data fetching when user/credentials change
    void fetchSessions();
  }, [fetchSessions, readKey]);

  // MV-6a: последний закоммиченный список и итог чтения — для тихого перечитывания.
  const latestRef = useRef({ sessions, read, previewSession });
  useEffect(() => { latestRef.current = { sessions, read, previewSession }; });

  // MV-6a: забор применил заметки с другого устройства — список перечитывается
  // тихо: без «читаем» и без скелета. Сбой чтения или облако не ответило —
  // прежний список на месте: сбой ≠ «пусто», а без облака из списка пропали бы
  // облачные заметки. Список успел поменяться за время чтения (своё действие,
  // догрузка текста) — свежий снимок поверх не кладём: его перечитает следующий
  // забор, а своё действие не откатится старым снимком.
  useEffect(() => onDomainEvent(e => {
    if (e.type !== 'sync.notesPulled' || e.userId !== userId) return;
    const before = latestRef.current;
    if (before.read.status !== 'done') return;
    const wasPartial = before.read.cloudFailed;
    void (async () => {
      try {
        const result = await loadAllSessions(userId, user, { withContent: true });
        if (!mountedRef.current || result.cloudLoadFailed) return;
        if (latestRef.current.sessions !== before.sessions) return;
        const fresh = result.sessions as ArchiveSession[];
        setSessions(prev => (prev === before.sessions ? fresh : prev));
        if (wasPartial) setRead({ status: 'done', cloudFailed: false });
        hydrateUntitledCloud(fresh);
        // MV-6b: что именно пришло — коротко подсвечивается.
        markPulled(pickPulledRows(e.ids, before.sessions, fresh, [latestRef.current.previewSession?.id, getActiveEditorDocumentId()]));
      } catch (err) {
        logger.warn('archive', 'Quiet archive reload failed', { error: String(err) });
      }
    })();
  }), [userId, user, hydrateUntitledCloud]);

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
    const flags = await loadSessionContent(user.uid, session.id);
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

  const activeSessions = sessions.filter(s => !s.trashedAt);
  const trashedSessions = sessions.filter(s => !!s.trashedAt);

  return {
    sessions, activeSessions, trashedSessions, listState, fetchSessions,
    handleDeleteSession, handleTrashSession, handleRestoreSession, handlePermanentDeleteSession, handleEmptyTrash,
    handleTagsChange, handleTitleChange, handleDateChange, handleLabelChange,
    previewSession, setPreviewSession, openPreview,
  };
}
