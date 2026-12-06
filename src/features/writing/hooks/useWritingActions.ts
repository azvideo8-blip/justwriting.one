import { rememberMetadataBase } from '../../../core/services/metadataBase';
import React from 'react';
import { useContentStore } from '../store/useContentStore';
import { useTimerStore } from '../store/useTimerStore';
import { useSessionMetaStore } from '../store/useSessionMetaStore';
import { resetAndClear, resetSession, loadDraftIntoStore } from '../store/storeActions';
import { useWritingSettings } from '../../../core/settings/WritingSettingsContext';
import { LifeLogDocument } from '../types/lifeLog';
import { StorageService } from '../../../core/services/StorageService';
import { LocalVersionService } from '../../../core/services/LocalVersionService';
import { useToast } from '../../../shared/components/Toast';
import { useLanguage } from '../../../shared/i18n';
import { useConfirmDialog } from '../../../shared/components/ConfirmDialog';

function isLifeLogDocument(doc: Session | LifeLogDocument): doc is LifeLogDocument {
  return 'totalWords' in doc && 'totalDuration' in doc;
}
import { SaveData } from '../components/WritingFinishModal';
import { Session } from '../../../types';
import { GuestSessionReturn } from './useGuestWritingSession';
import { CloudSessionReturn } from './useCloudWritingSession';
import { cleanupDraftsAfterSave, reportKeystrokeStats } from '../utils/sessionActions';
import { SetupMode } from '../components/WritingSetup';
import { reportError } from '../../../shared/errors/reportError';
import { logger } from '../../../shared/errors/logger';
import { emitDomainEvent } from '../../../core/events/domainEvents';
import { isBlankTitle } from '../../../shared/utils/titleUtils';
import { countWords } from '../../../shared/utils/countWords';
import { getEncryptionEnabled } from '../../../core/crypto/cryptoHelpers';
import { isVersionContentTooLarge } from '../../../core/services/VersionService';
import { waitForDictationDelivery } from './useDictation';

export type AnySessionReturn = GuestSessionReturn | CloudSessionReturn;

interface UseWritingActionsParams {
  session: AnySessionReturn;
  flow: {
    setSetupMode: (m: SetupMode | null) => void;
  };
}

export function useWritingActions({ session, flow }: UseWritingActionsParams) {
  const { t } = useLanguage();
  const { confirm } = useConfirmDialog();
  const { showToast } = useToast();
  const { setLifeLogVisible } = useWritingSettings();

  const isGuest = session.isGuest;
  const userId = session.userId;
  const _setSessionStatus = session.setStatus;
  const { handleStart: hookHandleStart } = session;
  const savingRef = React.useRef(false);

  // Аудит 06.12 П-4: своего useLifeLog здесь нет. Его данные никто не читал, а
  // перечитка после сохранения шла дважды (await refresh + note.saved): каждый
  // проход тянет все версии. Экземпляры, которые показывают журнал, ловят note.saved.

  const handleContinueDocument = React.useCallback(async (doc: LifeLogDocument) => {
    const currentStatus = useTimerStore.getState().status;
    const currentContent = useContentStore.getState().content.trim();
    if (currentStatus === 'writing' || currentStatus === 'paused' || currentContent.length > 0) {
      const ok = await confirm({
        title: t('writing_cancel_confirm'),
        message: t('writing_cancel_desc'),
        confirmLabel: t('finish_discard'),
        cancelLabel: t('writing_back'),
      });
      if (ok) await session.handleCancel();
      return;
    }
    try {
      let localId = doc.localId || '';
      let content = '';

      if (localId) {
        content = await LocalVersionService.getLatestContent(localId);
      } else if (doc.cloudId) {
        try {
          const copy = await StorageService.addLocalCopy(userId, doc.cloudId);
          localId = copy.localId;
          content = await LocalVersionService.getLatestContent(localId);
          if (copy.skippedVersions > 0) showToast(t('storage_download_versions_skipped', { count: copy.skippedVersions }), 'warning');
        } catch (e) {
          reportError(e, { action: 'writingActions/importCloudDoc' });
          throw e;
        }
      }

      // R7Q-002: пустой текст — это либо «версий ещё нет», либо «заметку
      // очистили». Отказывать только в первом случае: во втором заметка
      // оставалась нечитаемой через «Продолжить» (страховка считала отметку
      // `totalWords`, которая после сокращения текста остаётся большой).
      // Проверка идёт после `!content`, чтобы на обычном пути не считать версии.
      if (!content && !(localId && await LocalVersionService.hasVersion(localId)) && (doc.cloudId || !localId)) {
        throw new Error('Refusing to open empty editor for non-empty note');
      }

      // R7Q-001: отсечка хода — по фактическому тексту.
      // `doc.totalWords` для этого не годится: в облаке это наивысшая отметка длины
      // (0039, W-2), и после сокращения заметки ход писался бы в ноль.
      const baseline = countWords(content);

      loadDraftIntoStore({
        content,
        title: doc.title,
        wordCount: baseline,
        savedDocumentId: localId,
        accumulatedDuration: doc.totalDuration,
        initialDuration: doc.totalDuration,
      }, isGuest ? null : userId);

      // Reset goals so no false "goal reached" toast fires when loading a large doc
      useTimerStore.setState({ wordGoal: 0, timerDuration: 0, sessionStartWords: baseline });
      useContentStore.getState().setTags(doc.tags);
      useContentStore.getState().setLabelId(doc.labelId);
      // DA-11: что человек видел при открытии — с этим сравнивается правка в «Завершить».
      // Ревью DA-11: из редактора, а не из строки — редактор обрезает теги (10 штук,
      // 50 знаков), и сырые теги выдали бы обрезку за правку человека.
      const shown = useContentStore.getState();
      rememberMetadataBase(localId, { title: shown.title, tags: shown.tags, labelId: shown.labelId });
      flow.setSetupMode(null);
      // Stay idle — user clicks Start to begin writing (same as Archive continue)
      setLifeLogVisible(false);
    } catch (err) {
      reportError(err, { action: 'writingActions/continueDocument' });
      const errStr = String(err);
      if (errStr.includes('LOCKED')) {
        showToast(t('archive_note_locked'), 'error');
        window.dispatchEvent(new CustomEvent('open-vault-unlock'));
      } else if (!navigator.onLine) {
        // Без `|| '...'`: t() при отсутствии ключа возвращает сам ключ, а не
        // пустую строку, поэтому запасной текст никогда не показывался — он
        // лишь прятал то, что ключа нет.
        showToast(t('offline_action_unavailable'), 'error');
      } else {
        showToast(t('error_load_failed'), 'error');
      }
    }
  }, [userId, isGuest, setLifeLogVisible, showToast, t, flow, confirm, session]);

  const handleContinueSessionOrDoc = React.useCallback(async (sessionOrDoc: Session | LifeLogDocument) => {
    try {
      if (isLifeLogDocument(sessionOrDoc)) {
        await handleContinueDocument(sessionOrDoc);
      } else {
        // Archive passes an ArchiveSession (a Session carrying document storage
        // flags). Map it onto a LifeLogDocument and reuse the same continue path.
        const s = sessionOrDoc as Session & {
          _isLocal?: boolean;
          _linkedCloudId?: string;
          _hasCloudCopy?: boolean;
          _totalWords?: number;
          _totalDuration?: number;
          _sessionsCount?: number;
          _firstSessionAt?: number;
          _contentNotLoaded?: boolean;
        };
        const isLocal = !!s._isLocal && !s._contentNotLoaded;
        const cloudId = s._linkedCloudId || (!isLocal ? s.id : undefined);
        const doc: LifeLogDocument = {
          localId: isLocal ? s.id : undefined,
          cloudId,
          title: s.title || '',
          totalWords: s._totalWords ?? s.wordCount ?? 0,
          totalDuration: s._totalDuration ?? s.duration ?? 0,
          currentVersion: 0,
          sessionsCount: s._sessionsCount ?? 0,
          firstSessionAt: s._firstSessionAt ?? s.sessionStartTime ?? 0,
          lastSessionAt: s.sessionStartTime ?? 0,
          tags: s.tags || [],
          labelId: s.labelId,
          storage: { local: isLocal, cloud: !!(s._hasCloudCopy || cloudId || !isLocal) },
        };
        await handleContinueDocument(doc);
      }
    } catch (err) {
      logger.error('writingActions', 'Continue failed', { error: String(err) });
      reportError(err, { action: 'writingActions/continueSessionOrDoc' });
      showToast(t('error_continue_session'), 'error');
    }
  }, [handleContinueDocument, showToast, t]);

  const handleSave = React.useCallback(async (data: SaveData) => {
    if (savingRef.current) return null;
    savingRef.current = true;

    try {
      // Аудит 03.12 обл. 7 Н-1: сказанное доезжает до редактора до снимка текста.
      await waitForDictationDelivery();
      useContentStore.getState().recalcStats();
      const contentState = useContentStore.getState();
      const timerState = useTimerStore.getState();
      const metaState = useSessionMetaStore.getState();
      const totalSeconds = timerState.accumulatedDuration +
        Math.max(0, timerState.getSessionSeconds());
      const sessionSeconds = Math.max(0, totalSeconds - timerState.initialDuration);

      const sessionNewWords = Math.max(0, contentState.wordCount - contentState.initialWordCount);

      const rawTitle = (data.title || contentState.title || '').trim();
      const saveData = {
        title: isBlankTitle(rawTitle) ? '' : rawTitle,
        content: contentState.content,
        wordCount: sessionNewWords,
        documentWordCount: contentState.wordCount,
        duration: sessionSeconds,
        documentDuration: totalSeconds,
        wpm: contentState.wpm,
        isPublic: false,
        tags: data.tags,
        labelId: data.labelId,
        goalWords: timerState.wordGoal > 0 ? timerState.wordGoal : undefined,
        goalTime: timerState.timerDuration > 0 ? timerState.timerDuration : undefined,
        goalReached: timerState.wordGoal > 0 && sessionNewWords >= timerState.wordGoal,
        sessionStartedAt: new Date(metaState.sessionStartTime ?? Date.now()),
        mood: data.mood,
      };

      const isEncrypted = !isGuest && Boolean(getEncryptionEnabled(userId));
      const isTooLarge = isVersionContentTooLarge(contentState.content, isEncrypted);

      const existingDocId = metaState.savedDocumentId;

      let cloudSynced = false;
      if (existingDocId) {
        const saveResult = await StorageService.saveVersion(userId, existingDocId, saveData);
        cloudSynced = saveResult.cloudSynced;
        if (saveResult.forked) {
          const forkTitle = saveResult.forkTitle || '';
          // Не «сохранено» зелёным: в облаке своя версия, твоя лежит копией — это повод посмотреть.
          showToast(t('sync_version_saved_as_copy', { title: forkTitle }), 'warning');
        }
      } else {
        const result = await StorageService.saveNew(userId, saveData);
        useSessionMetaStore.getState().setSavedDocumentId(result.localId);
      }

      const docIdToSync = useSessionMetaStore.getState().savedDocumentId;

      if (!isTooLarge) {
        const cleanupRes = await cleanupDraftsAfterSave(userId, isGuest, docIdToSync);
        if (!existingDocId && !isGuest) {
          cloudSynced = cleanupRes.cloudSynced;
        }
      } else {
        await cleanupDraftsAfterSave(userId, isGuest, null);
      }

      // Reset AFTER cleanup succeeds (so content survives a cleanup failure), but
      // BEFORE the refreshes below: those await, and an autosave firing in that gap
      // would read the still-populated stores and write the just-deleted draft back
      // to IndexedDB — resurrecting it as a phantom "unsaved draft".
      resetSession();

      emitDomainEvent({ type: 'note.saved', documentId: docIdToSync ?? undefined, userId });

      return { docId: docIdToSync ?? null, cloudSynced, isTooLarge };
    } catch (e) {
      reportError(e, { action: 'writingActions/save' });
      throw e;
    } finally {
      savingRef.current = false;
    }
  }, [userId, isGuest, showToast, t]);

  const handlePlay = React.useCallback(() => {
    const currentStatus = useTimerStore.getState().status;
    if (currentStatus === 'idle') {
      useTimerStore.getState().startFreeSession(useContentStore.getState().wordCount);
      hookHandleStart();
    } else if (currentStatus === 'paused') {
      useTimerStore.getState().resumeSession();
    }
  }, [hookHandleStart]);

  const handlePause = React.useCallback(() => {
    useTimerStore.getState().pauseSession();
  }, []);

  const handleNew = React.useCallback(async () => {
    const { wordCount } = useContentStore.getState();
    // D-3: раньше подтверждение зависело ещё и от статуса сессии, поэтому
    // «Новая заметка» на idle — продолженная заметка, восстановленный черновик —
    // стирала текст и удаляла черновик молча. Надёжного признака «текст не
    // менялся после сохранения» в сторе нет (undo-стек заполняется не на каждый
    // символ), поэтому спрашиваем при любом непустом редакторе.
    if (wordCount > 0) {
      const ok = await confirm({
        title: t('writing_cancel_confirm'),
        message: t('writing_cancel_desc'),
        confirmLabel: t('finish_discard'),
        cancelLabel: t('writing_back'),
      });
      if (ok) await session.handleCancel();
      return;
    }
    resetAndClear();
    try {
      await cleanupDraftsAfterSave(userId, isGuest, null);
    } catch (e) {
      reportError(e, { action: 'writingActions/new' });
    }
  }, [isGuest, userId, confirm, session, t]);

  const handleFinish = React.useCallback((keystrokeTrackerRef: React.RefObject<{ getStats: () => { kpm: number; ikiMedian: number; ikiCv: number; sampleSize: number; kpmWpmRatio?: number } | null; reset: () => void } | null>) => {
    const { status } = useTimerStore.getState();
    if (status === 'writing') {
      useTimerStore.getState().pauseSession();
    }
    const stats = keystrokeTrackerRef.current?.getStats();
    if (stats) {
      reportKeystrokeStats(stats, useContentStore.getState().wpm, useTimerStore.getState().getElapsedSeconds());
    }
    keystrokeTrackerRef.current?.reset();
  }, []);

  const handleOpen = React.useCallback(async () => {
    setLifeLogVisible(true);
  }, [setLifeLogVisible]);

  return React.useMemo(() => ({
    handleSave,
    handlePlay,
    handlePause,
    handleNew,
    handleFinish,
    handleOpen,
    handleContinueDocument,
    handleContinueSessionOrDoc,
    savingRef,
  }), [handleSave, handlePlay, handlePause, handleNew, handleFinish, handleOpen, handleContinueDocument, handleContinueSessionOrDoc]);
}
