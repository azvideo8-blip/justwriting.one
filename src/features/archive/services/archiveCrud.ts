import { serverClockSkewSec } from '../../../core/auth/serverClockSkew';
import { CLOCK_SKEW_THRESHOLD_SEC } from '../../../core/auth/supabaseAuthProvider';
import type { AppUser } from '../../../core/auth/types';
import { DocumentService } from '../../../core/services/DocumentService';
import { LocalDocumentService } from '../../../core/services/LocalDocumentService';
import type { MetadataField } from '../../../core/storage/localDb';
import { StorageService } from '../../../core/services/StorageService';
import { SyncService } from '../../../core/services/SyncService';
import { CloudSyncService } from '../../../core/services/CloudSyncService';
import { ArchiveSession } from '../types';
import { reportError } from '../../../shared/errors/reportError';
import { emitDomainEvent } from '../../../core/events/domainEvents';
import { useActivityLogStore } from '../../../shared/activity/useActivityLogStore';

type ArchiveField = 'tags' | 'title' | 'date' | 'labelId';
const ARCHIVE_FIELD_TO_META: Record<ArchiveField, MetadataField> = { tags: 'tags', title: 'title', date: 'lastSessionAt', labelId: 'labelId' };
type ArchiveFieldValue = string[] | string | Date | undefined;

// R3-1: правка метаданных не дошла до облака. Одной постановки в очередь мало:
// дренаж по связанной заметке шлёт только счётчики, и правка терялась с
// пометкой «сохранено». Флаг говорит дренажу дослать метаданные целиком.
// BR-9 (класс RA1-1): владелец нужен обоим вызовам — без него база резолвится
// через `getCurrentUser()`, а в окне восстановления сессии это гостевая база:
// флаг и задача оставались в `justwriting-local`, заметка — в базе аккаунта.
async function queueMetadataRetry(localId: string, userId: string, field: MetadataField): Promise<void> {
  try {
    await LocalDocumentService.setMetadataDirty(localId, true, userId, field);
  } catch (e) {
    reportError(e, { action: 'queueMetadataRetry_flag', documentId: localId });
  }
  await SyncService.addToQueue(localId, userId);
}

export async function toggleAIExclusion(
  session: ArchiveSession,
  excluded: boolean,
  user: AppUser | null,
  userId: string
): Promise<{ success: boolean; cloudSyncFailed?: boolean }> {
  if (session._locked) throw new Error('LOCKED: cannot modify locked session');
  if (session._decryptionError) throw new Error('DECRYPTION_ERROR: cannot modify unreadable session');
  let cloudSyncFailed = false;

  if (session._isLocal) {
    await LocalDocumentService.updateExcludedFromAI(session.id, excluded, userId);
    emitDomainEvent({ type: 'note.excludedFromAI', documentId: session.id, excluded });
    if (session._linkedCloudId && user) {
      await DocumentService.updateExcludedFromAI(user.uid, session._linkedCloudId, excluded).catch(e => {
        cloudSyncFailed = true;
        reportError(e, { action: 'toggleAIExclusion_cloud', documentId: session._linkedCloudId });
        void queueMetadataRetry(session.id, userId, 'excludedFromAI');
      });
    }
    return cloudSyncFailed ? { success: true, cloudSyncFailed } : { success: true };
  }

  // Cloud-only document
  if (user) {
    try {
      await DocumentService.updateExcludedFromAI(user.uid, session.id, excluded);
      emitDomainEvent({ type: 'note.excludedFromAI', documentId: session.id, excluded });
    } catch (e) {
      reportError(e, { action: 'toggleAIExclusion_cloudOnly', documentId: session.id });
      cloudSyncFailed = true;
      try {
        const { localId } = await CloudSyncService.addLocalCopy(user.uid, session.id);
        await LocalDocumentService.updateExcludedFromAI(localId, excluded, userId);
        emitDomainEvent({ type: 'note.excludedFromAI', documentId: localId, excluded });
        void queueMetadataRetry(localId, userId, 'excludedFromAI');
      } catch (localErr) {
        reportError(localErr, { action: 'toggleAIExclusion_localFallback', documentId: session.id });
        throw localErr;
      }
    }
  }
  return cloudSyncFailed ? { success: true, cloudSyncFailed } : { success: true };
}

export async function updateArchiveField(
  session: ArchiveSession,
  field: ArchiveField,
  value: ArchiveFieldValue,
  user: AppUser | null,
  userId: string
): Promise<{ success: boolean; cloudSyncFailed?: boolean }> {
  if (session._locked) throw new Error('LOCKED: cannot modify locked session');
  if (session._decryptionError) throw new Error('DECRYPTION_ERROR: cannot modify unreadable session');
  let cloudSyncFailed = false;

  if (session._isLocal) {
    // DA-11 (разбор Fable 27.11): облачный номер — из свежей строки, а не из снимка
    // списка. Заметку мог связать дренаж, пока экран был открыт: по снимку правка
    // оставалась локальной навсегда. Не прочиталось — берём снимок, как раньше.
    let linkedCloudId = session._linkedCloudId;
    if (!linkedCloudId) {
      try {
        linkedCloudId = (await LocalDocumentService.getDocument(session.id, userId))?.linkedCloudId || undefined;
      } catch (e) {
        reportError(e, { action: 'updateArchiveField_linkRead', documentId: session.id });
      }
    }
    if (field === 'tags') {
      const tags = Array.isArray(value) ? value : [];
      await LocalDocumentService.updateTags(session.id, tags, userId);
      if (linkedCloudId && user) {
        await DocumentService.updateTags(user.uid, linkedCloudId, tags).catch(e => {
          cloudSyncFailed = true;
          reportError(e, { action: 'updateArchiveField_tags', documentId: linkedCloudId });
          // Queue the LOCAL id — the drain (_drainPendingQueue -> addCloudCopy)
          // looks up a local IndexedDB document by this id, not a cloud one.
          void queueMetadataRetry(session.id, userId, 'tags');
        });
      }
    } else if (field === 'title') {
      const title = typeof value === 'string' ? value : '';
      await LocalDocumentService.updateTitle(session.id, title, userId);
      if (linkedCloudId && user) {
        await DocumentService.updateTitle(user.uid, linkedCloudId, title).catch(e => {
          cloudSyncFailed = true;
          reportError(e, { action: 'updateArchiveField_title', documentId: linkedCloudId });
          // Queue the LOCAL id — the drain (_drainPendingQueue -> addCloudCopy)
          // looks up a local IndexedDB document by this id, not a cloud one.
          void queueMetadataRetry(session.id, userId, 'title');
        });
      }
    } else if (field === 'date') {
      if (!(value instanceof Date)) throw new Error('Expected Date for date field');
      const ts = value.getTime();
      await LocalDocumentService.updateDate(session.id, { lastSessionAt: ts }, userId);
      if (linkedCloudId && user) {
        await DocumentService.updateDate(user.uid, linkedCloudId, { lastSessionAt: value }).catch(e => {
          cloudSyncFailed = true;
          reportError(e, { action: 'updateArchiveField_date', documentId: linkedCloudId });
          // Queue the LOCAL id — the drain (_drainPendingQueue -> addCloudCopy)
          // looks up a local IndexedDB document by this id, not a cloud one.
          void queueMetadataRetry(session.id, userId, 'lastSessionAt');
        });
      }
    } else if (field === 'labelId') {
      const labelId = typeof value === 'string' || value === undefined ? value : undefined;
      await LocalDocumentService.updateLabelId(session.id, labelId, userId);
      if (linkedCloudId && user) {
        await DocumentService.updateLabelId(user.uid, linkedCloudId, labelId).catch(e => {
          cloudSyncFailed = true;
          reportError(e, { action: 'updateArchiveField_labelId', documentId: linkedCloudId });
          // Queue the LOCAL id — the drain (_drainPendingQueue -> addCloudCopy)
          // looks up a local IndexedDB document by this id, not a cloud one.
          void queueMetadataRetry(session.id, userId, 'labelId');
        });
      }
    }
    return cloudSyncFailed ? { success: true, cloudSyncFailed } : { success: true };
  }

  // Cloud-only: try cloud, fallback to local copy on failure
  if (user) {
    // Validate before try/catch so type errors still propagate
    if (field === 'date' && !(value instanceof Date)) throw new Error('Expected Date for date field');

    try {
      if (field === 'tags') {
        const tags = Array.isArray(value) ? value : [];
        await DocumentService.updateTags(user.uid, session.id, tags);
      } else if (field === 'title') {
        const title = typeof value === 'string' ? value : '';
        await DocumentService.updateTitle(user.uid, session.id, title);
      } else if (field === 'date') {
        if (value instanceof Date) await DocumentService.updateDate(user.uid, session.id, { lastSessionAt: value });
      } else if (field === 'labelId') {
        const labelId = typeof value === 'string' || value === undefined ? value : undefined;
        await DocumentService.updateLabelId(user.uid, session.id, labelId);
      }
    } catch (e) {
      reportError(e, { action: `updateArchiveField_${field}_cloudOnly`, documentId: session.id });
      cloudSyncFailed = true;

      // Create (or reuse) a local shadow copy so the edit persists and can be
      // synced later. addLocalCopy pulls the real content/versions from the
      // cloud (not just metadata) and reuses an existing local copy from a
      // previous failed edit instead of creating a duplicate — reimplementing
      // that here previously left new local docs with 0 versions (looked
      // empty) and queued the CLOUD id instead of the new local id (the drain
      // expects a local id, so the sync would never actually complete).
      try {
        const { localId } = await CloudSyncService.addLocalCopy(user.uid, session.id);
        await _applyLocalFieldEdit(localId, field, value, userId);
        void queueMetadataRetry(localId, userId, ARCHIVE_FIELD_TO_META[field]);
      } catch (localErr) {
        reportError(localErr, { action: `updateArchiveField_${field}_localFallback`, documentId: session.id });
        // Both cloud AND the local fallback failed — nothing was persisted
        // anywhere. Rethrow so the caller's existing catch shows a real error
        // instead of the optimistic UI update proceeding on a silent lie.
        throw localErr;
      }
    }
  }
  return cloudSyncFailed ? { success: true, cloudSyncFailed } : { success: true };
}

async function _applyLocalFieldEdit(
  localId: string,
  field: ArchiveField,
  value: ArchiveFieldValue,
  ownerId: string
): Promise<void> {
  if (field === 'tags') {
    await LocalDocumentService.updateTags(localId, Array.isArray(value) ? value : [], ownerId);
  } else if (field === 'title') {
    await LocalDocumentService.updateTitle(localId, typeof value === 'string' ? value : '', ownerId);
  } else if (field === 'date') {
    if (value instanceof Date) {
      await LocalDocumentService.updateDate(localId, { lastSessionAt: value.getTime() }, ownerId);
    }
  } else if (field === 'labelId') {
    await LocalDocumentService.updateLabelId(localId, typeof value === 'string' || value === undefined ? value : undefined, ownerId);
  }
}

export async function trashArchiveSession(
  session: ArchiveSession,
  userId: string
): Promise<{ cloudSynced: boolean }> {
  const localId = session._isLocal ? session.id : undefined;
  let cloudId = session._hasCloudCopy ? (session._linkedCloudId || session.id) : undefined;
  if (localId && !cloudId) {
    try {
      const fresh = await LocalDocumentService.getDocument(localId, userId);
      if (fresh?.linkedCloudId) cloudId = fresh.linkedCloudId;
    } catch { /* намеренно: берём снимок; StorageService повторит поиск и скажет, если не смог */ }
  }
  const result = await StorageService.trashDocument(userId, localId, cloudId);
  emitDomainEvent({ type: 'note.trashed', documentId: session.id });
  useActivityLogStore.getState().addActivity('activity_note_trashed', undefined, 'info', 'archive');
  return result;
}

export async function restoreArchiveSession(
  session: ArchiveSession,
  userId: string
): Promise<{ cloudSynced: boolean }> {
  const localId = session._isLocal ? session.id : undefined;
  let cloudId = session._hasCloudCopy ? (session._linkedCloudId || session.id) : undefined;
  if (localId && !cloudId) {
    try {
      const fresh = await LocalDocumentService.getDocument(localId, userId);
      if (fresh?.linkedCloudId) cloudId = fresh.linkedCloudId;
    } catch { /* намеренно: берём снимок; StorageService повторит поиск и скажет, если не смог */ }
  }
  const result = await StorageService.restoreDocument(userId, localId, cloudId);
  emitDomainEvent({ type: 'note.restored', documentId: session.id });
  useActivityLogStore.getState().addActivity('activity_note_restored', undefined, 'info', 'archive');
  return result;
}

function logTrashCloudPending(count: number): void {
  useActivityLogStore.getState().addActivity('activity_trash_cloud_pending', { count }, 'warning', 'archive');
}

/**
 * DA-6 (проход 27.11): корзину чистили по снимку, снятому при открытии экрана.
 * Заметку, восстановленную тем временем в соседней вкладке или на другом
 * устройстве (забор приносит её раз в проход), удаляли навсегда. Перед удалением
 * строка перечитывается: восстановлена, исчезла или не прочиталась — не трогаем
 * («нет ответа» ≠ «можно удалять»). Облачная заметка без локальной копии — по
 * снимку, как раньше: локально перечитать нечего.
 */
async function trashState(session: ArchiveSession, userId: string, minAgeMs = 0, now = Date.now()): Promise<'trashed' | 'restored' | 'unreadable'> {
  if (!session._isLocal) return 'trashed';
  try {
    const fresh = await LocalDocumentService.getDocument(session.id, userId);
    if (!fresh?.trashedAt) return 'restored';
    return minAgeMs === 0 || now - fresh.trashedAt > minAgeMs ? 'trashed' : 'restored';
  } catch (e) {
    reportError(e, { action: 'trashState_read', sessionId: session.id });
    return 'unreadable';
  }
}

export async function emptyTrash(
  trashedSessions: ArchiveSession[],
  userId: string
): Promise<{ successCount: number; failCount: number; cloudPending: number; deletedIds: string[]; restoredIds: string[] }> {
  let successCount = 0;
  // Восстановлена тем временем — не удаляем и называем вызывающему: на экране она
  // уже не в корзине. Не прочиталась — отказ, а не «очищено» (ревью DA-6).
  const restoredIds: string[] = [];
  let failCount = 0;
  // Дейлик 25.11 (Н-1): с устройства удалено, облако не приняло — задача в очереди.
  let cloudPending = 0;
  const deletedIds: string[] = [];
  for (const session of trashedSessions) {
    try {
      const state = await trashState(session, userId);
      if (state === 'restored') { restoredIds.push(session.id); continue; }
      if (state === 'unreadable') { failCount++; continue; }
      const res = await deleteArchiveSession(session, userId, { skipActivityLog: true });
      // Дейлик 02.12 Н-1: облако ответило «восстановили на другом устройстве».
      if (res.reason === 'restored') { restoredIds.push(session.id); continue; }
      if (!res.applied || res.derivativesOk === false) {
        failCount++;
      } else {
        successCount++;
        if (!res.cloudSynced) cloudPending++;
        deletedIds.push(session.id);
      }
    } catch (e) {
      failCount++;
      reportError(e, { action: 'emptyTrash_single', sessionId: session.id });
    }
  }
  useActivityLogStore.getState().addActivity(
    failCount > 0 ? 'activity_trash_cleared_partial' : 'activity_trash_cleared',
    failCount > 0 ? { success: successCount, failed: failCount } : { count: successCount },
    failCount > 0 ? 'warning' : 'info', 'archive');
  if (cloudPending > 0) logTrashCloudPending(cloudPending);
  return { successCount, failCount, cloudPending, deletedIds, restoredIds };
}

export async function deleteArchiveSession(
  session: ArchiveSession,
  userId: string,
  opts?: { skipActivityLog?: boolean }
): Promise<{ cloudSynced: boolean; derivativesOk: boolean; applied: boolean; reason?: 'restored' | 'unreadable' | 'cloud_unreadable' }> {
  // Дейлик 29.11 (Н-1): «Удалить навсегда» по одной заметке шёл по снимку экрана
  // корзины — заметку, восстановленную тем временем в соседней вкладке или на
  // телефоне (забор приносит её сам), удалял навсегда. Правило — здесь, где сходятся
  // все входы удаления из корзины: перечитать строку, как emptyTrash и авточистка.
  if (session.trashedAt) {
    const state = await trashState(session, userId);
    if (state !== 'trashed') return { cloudSynced: true, derivativesOk: true, applied: false, reason: state };
  }
  const localId = session._isLocal ? session.id : undefined;
  let cloudId = session._hasCloudCopy ? (session._linkedCloudId || session.id) : undefined;
  // The snapshot above was captured when the confirm dialog opened; a background
  // sync can link a cloud copy in between. Trusting the stale flag deletes only the
  // local copy and orphans the cloud document, which then reappears in the archive.
  if (localId && !cloudId) {
    try {
      const fresh = await LocalDocumentService.getDocument(localId, userId);
      if (fresh?.linkedCloudId) cloudId = fresh.linkedCloudId;
    } catch { /* намеренно: берём снимок; StorageService повторит поиск и скажет, если не смог */ }
  }
  const result = await StorageService.deleteDocument(userId, localId, cloudId, { fromTrash: Boolean(session.trashedAt) });
  // Ревью 0.11.32 / дейлик 02.12 Н-1: удаление снято — заметку восстановили на другом
  // устройстве; она вернётся с облака. Не «удалено»: тот же ответ, что у перечитки
  // корзины выше. Облако не ответило — «не удалось», не «ещё загружается».
  if (result.restoredElsewhere) return { cloudSynced: true, derivativesOk: true, applied: false, reason: 'restored' };
  // Без ответа облака навсегда не удаляем: нельзя знать, не восстановили ли заметку.
  if (result.cloudUnreadable) return { cloudSynced: false, derivativesOk: true, applied: false, reason: 'cloud_unreadable' };
  if (!result.applied) {
    return result;
  }
  // DY6-5: note.deleted эмитит ядро StorageService.deleteDocument — второй
  // копии сигнала не было бы (подписчики чистят производные один раз).
  if (result.derivativesOk === false) {
    // N-51: заметка удалена, а часть её разборов ИИ — нет. «Удалено навсегда»
    // без оговорки было бы неправдой.
    useActivityLogStore.getState().addActivity(
      'activity_note_deleted_derivatives',
      { action: 'deleteArchiveSession_derivatives', documentId: session.id }, 'warning', 'archive');
  } else if (!opts?.skipActivityLog) {
    useActivityLogStore.getState().addActivity('activity_note_deleted', undefined, 'info', 'archive');
  }
  return result;
}

export const TRASH_EXPIRATION_MS = 10 * 24 * 60 * 60 * 1000;

export async function pruneExpiredTrash(
  sessions: ArchiveSession[],
  userId: string,
  now: number = Date.now()
): Promise<{ prunedCount: number; remainingSessions: ArchiveSession[] }> {
  const expired: ArchiveSession[] = [];
  const remainingSessions: ArchiveSession[] = [];

  for (const s of sessions) {
    if (s.trashedAt && (now - s.trashedAt > TRASH_EXPIRATION_MS)) {
      expired.push(s);
    } else {
      remainingSessions.push(s);
    }
  }

  // N-50: из списка уходит только то, что действительно удалено. Неудалённое
  // остаётся видимым в корзине — иначе интерфейс говорил бы «удалено», а
  // заметка лежала бы и на устройстве, и в облаке. Повтор — при следующем открытии.
  // Облако не приняло удаление — заметка уходит из списка, как при удалении по
  // одной (задача в очереди), но журнал это называет (дейлик 25.11, Н-1).
  let prunedCount = 0;
  let cloudPending = 0;
  // EC-3 (SYS-1 R4): «прошло 10 дней» считают часы устройства. Ушли вперёд — удаление
  // навсегда раньше срока. Расхождение с сервером велико или не измерено — ждём
  // следующего открытия: удаление необратимо, ожидание ничего не стоит.
  if (expired.length > 0) {
    const skewSec = await serverClockSkewSec();
    if (skewSec === null || Math.abs(skewSec) >= CLOCK_SKEW_THRESHOLD_SEC) {
      reportError(new Error('pruneExpiredTrash: device clock not verified'), { action: 'pruneExpiredTrash_clockSkew', skewSec }, 'warning');
      remainingSessions.push(...expired.splice(0));
    }
  }
  if (expired.length > 0) {
    // DA-6: срок проверяется по свежей строке — восстановленную не удаляем.
    const states = await Promise.all(expired.map(s => trashState(s, userId, TRASH_EXPIRATION_MS, now)));
    for (let i = expired.length - 1; i >= 0; i--) {
      if (states[i] !== 'trashed') remainingSessions.push(...expired.splice(i, 1));
    }
  }
  if (expired.length > 0) {
    const results = await Promise.allSettled(expired.map(s => deleteArchiveSession(s, userId, { skipActivityLog: true })));
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value.applied && r.value.derivativesOk !== false) {
        prunedCount++;
        if (!r.value.cloudSynced) cloudPending++;
      } else {
        if (r.status === 'rejected') {
          reportError(r.reason, { action: 'pruneExpiredTrash_single', sessionId: expired[i]!.id });
        }
        remainingSessions.push(expired[i]!);
      }
    });
  }

  if (cloudPending > 0) logTrashCloudPending(cloudPending);
  return { prunedCount, remainingSessions };
}
