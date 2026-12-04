import { getLocalDb } from '../storage/localDb';
import { logger } from '../../shared/errors/logger';
import { withDocumentLock } from '../sync/withDocumentLock';
import { reportError } from '../../shared/errors/reportError';
import { StorageService } from './StorageService';
import { LocalDocumentService } from './LocalDocumentService';
import { DocumentService } from './DocumentService';
import { CloudSyncService, CLOUD_COPY_LOCAL_ONLY, CLOUD_COPY_TOMBSTONE, type ReconcileSummary, type PullNotesResult } from './CloudSyncService';
import { RevUnavailableError } from '../data/providers/pullChanges';
import { clearSyncRevCursor } from '../sync/revCursor';
import { syncPullByRevEnabled } from '../sync/syncFlags';
import { cloudSyncEnabled } from '../sync/cloudSyncEnabled';
import { syncStatusOf } from '../sync/syncStatus';
import { isPoisonSyncError, isRevivableOnUnlock, classifySyncError } from '../sync/classifySyncError';
import { isVaultLocked } from '../crypto/cryptoHelpers';
import { syncStreakFreezesWithCloud } from '../utils/streakFreeze';
import { announceQueueChange, addToSyncQueue } from './syncQueueOps';
import { emitDomainEvent } from '../events/domainEvents';
import pLimit from 'p-limit';

const _syncInProgress = new Map<string, boolean>();
// S1-6: сервер без 0045 запоминается на сессию — не долбить его каждым
// событием. Сбрасывается только перезагрузкой страницы/выпуском.
const _revUnavailableSessions = new Set<string>();
const limit = pLimit(5);

// AUDIT-H4 / FU-2: ядовитые ошибки (isPoisonSyncError: DECRYPTION_ERROR, LOCKED,
// Invalid sessionStartedAt, ENCRYPT_REQUIRED) не исправятся простыми ретраями — задача уходит в карантин
// сразу; остальным (включая SYNC_UNRESOLVED) даём MAX_ATTEMPTS проходов, потом тоже карантин.
// DEEP-4: LOCKED/ENCRYPT_REQUIRED/SYNC_UNRESOLVED детерминированы или ждут ключа;
// broadcast-канал vault оживляет задачи (isRevivableOnUnlock), когда сейф открыт.
const MAX_ATTEMPTS = 10;
// R-9: задача, которую сеть не пускает дольше суток подряд, — один сигнал в
// телеметрию (без текста заметки), иначе вечная очередь молчит.
const NETWORK_STALL_MS = 24 * 60 * 60_000;

// EA-12: чтение и запись счётчика — в одной readwrite-транзакции. Раньше это
// были две разные: два параллельных сбоя видели одно n и оба писали n+1
// (карантин откладывался), а задача, удалённая другой вкладкой, записывалась обратно.
async function bumpAttempts(taskId: string, reason: unknown, ownerId?: string): Promise<void> {
  const db = await getLocalDb(ownerId);
  const tx = db.transaction('syncQueue', 'readwrite');
  const item = await tx.store.get(taskId);
  if (!item || item.dead) {
    await tx.done;
    return;
  }
  const reasonStr = String(reason);
  // F-1: пока сейф заперт, «нужен ключ» — ожидаемое состояние, не поломка:
  // счётчик не растёт, карантина нет, откроют сейф — задача уйдёт сама.
  // Та же ошибка при открытом сейфе детерминирована и карантинится как раньше.
  // DE-7: fetch не дошёл до сервера — та же пауза, что офлайн (D1-3).
  const category = classifySyncError(reason);
  if (category === 'network') {
    const networkSince = item.networkSince ?? Date.now();
    const stalled = !item.networkStallReported && Date.now() - networkSince > NETWORK_STALL_MS;
    await tx.store.put({ ...item, lastError: reasonStr, networkSince, networkStallReported: item.networkStallReported || stalled });
    await tx.done;
    if (stalled) {
      reportError(new Error('Sync task has waited on the network for over 24h'), { taskId, type: item.type, sinceMs: networkSince }, 'warning');
    }
    return;
  }
  if (ownerId && category === 'blocked-until-unlock' && isVaultLocked(ownerId)) {
    await tx.store.put({ ...item, lastError: reasonStr });
    await tx.done;
    return;
  }
  const attempts = (item.attempts ?? 0) + 1;
  const dead = isPoisonSyncError(reason) || attempts >= MAX_ATTEMPTS;
  // Сеть вернулась, сбой другой — отсчёт «в network» начинается заново.
  await tx.store.put({ ...item, attempts, dead, lastError: reasonStr, networkSince: undefined, networkStallReported: undefined });
  await tx.done;
  if (dead) {
    reportError(new Error('Sync task quarantined'), { taskId, attempts, reason: reasonStr }, 'warning');
    announceQueueChange();
  }
}

export interface SyncUnsyncedSummary {
  unsyncedCount: number;
  behindCount: number;
  unlinkedCount: number;
  deviceOnlyCount: number;
  hasUnknown: boolean;
  deadCount?: number;
}

export interface SyncPendingResult {
  drained: number;
  failed: number;
  skippedReason?: 'sync_disabled' | 'in_progress' | 'vault_locked' | 'offline' | undefined;
  /** DA-2: синхронизация выключена, но удаления ушли (PR-1); правки ждут. */
  deletesOnly?: true | undefined;
}

/**
 * Итог «Отправить все заметки»: `synced`/`failed` включают результат дренажа очереди;
 * `skipped` — заметки, исключённые из выгрузки (заперты, нечитаемы, «только на устройстве»);
 * `skippedReason` — почему не ушла очередь (заперт сейф, офлайн).
 */
export interface SyncAllResult {
  synced: number;
  failed: number;
  inProgress?: true;
  skipped?: number;
  /** Их id — чтобы назвать только перенесённые или импортированные. */
  skippedIds?: string[];
  /** Задачи, оставшиеся ждать в очереди (из `failed` — те, что встали в очередь). */
  queued?: number;
  skippedReason?: SyncPendingResult['skippedReason'];
}

/**
 * MV-6a: забор что-то применил — открытый архив перечитывает список (тихо) и
 * подсвечивает пришедшее. В событии только uuid — ни заголовков, ни текста.
 */
function announceNotesPulled(userId: string, res: PullNotesResult): PullNotesResult {
  if (!res.locked && res.downloaded + res.reconciled > 0) {
    emitDomainEvent({ type: 'sync.notesPulled', userId, ids: res.appliedIds });
  }
  return res;
}

export const SyncService = {
  addToQueue: addToSyncQueue,

  async removeQueueTasksForDocument(documentId: string, ownerId?: string): Promise<void> {
    const db = await getLocalDb(ownerId);
    const tx = db.transaction('syncQueue', 'readwrite');
    const all = await tx.store.getAll();
    const matching = all.filter(t => (t.documentId === documentId || t.id === `sync_${documentId}`) && !t.id.startsWith('lock_cloud_'));
    for (const item of matching) {
      await tx.store.delete(item.id);
    }
    await tx.done;
    if (matching.length > 0) announceQueueChange();
  },

  async reviveLockedTasks(userId?: string): Promise<number> {
    const db = await getLocalDb(userId);
    const queue = await db.getAll('syncQueue');
    const toRevive = queue.filter(item =>
      Boolean(item.dead) &&
      isRevivableOnUnlock(item.lastError) &&
      (userId ? item.ownerId === undefined || item.ownerId === userId : true)
    );
    if (toRevive.length === 0) return 0;
    const tx = db.transaction('syncQueue', 'readwrite');
    for (const item of toRevive) {
      await tx.store.put({ ...item, dead: false, attempts: 0 });
    }
    await tx.done;
    announceQueueChange();
    return toRevive.length;
  },

  async retryQuarantinedTasks(userId?: string): Promise<number> {
    const db = await getLocalDb(userId);
    const queue = await db.getAll('syncQueue');
    const toRevive = queue.filter(item =>
      Boolean(item.dead) &&
      (userId ? item.ownerId === undefined || item.ownerId === userId : true)
    );
    if (toRevive.length === 0) return 0;
    const tx = db.transaction('syncQueue', 'readwrite');
    for (const item of toRevive) {
      await tx.store.put({ ...item, dead: false, attempts: 0 });
    }
    await tx.done;
    announceQueueChange();
    return toRevive.length;
  },

  async getPendingCount(userId?: string): Promise<number> {
    const db = await getLocalDb(userId);
    const all = await db.getAll('syncQueue');
    return all.filter(i =>
      !i.id.startsWith('lock_cloud_') &&
      !i.dead &&
      (userId ? (i.ownerId === undefined || i.ownerId === userId) : true)
    ).length;
  },

  async getDeadCount(userId?: string): Promise<number> {
    const db = await getLocalDb(userId);
    const all = await db.getAll('syncQueue');
    return all.filter(i =>
      !i.id.startsWith('lock_cloud_') &&
      Boolean(i.dead) &&
      (userId ? (i.ownerId === undefined || i.ownerId === userId) : true)
    ).length;
  },

  async getPendingDeletionsCount(userId?: string): Promise<number> {
    const db = await getLocalDb(userId);
    const all = await db.getAll('syncQueue');
    return all.filter(i =>
      !i.id.startsWith('lock_cloud_') &&
      !i.dead &&
      i.type === 'delete' &&
      (userId ? (i.ownerId === undefined || i.ownerId === userId) : true)
    ).length;
  },

  async getUnsyncedSummary(userId: string): Promise<SyncUnsyncedSummary> {
    const localDocs = await LocalDocumentService.getDocumentsByOwner(userId);
    let behindCount = 0;
    let unlinkedCount = 0;
    let deviceOnlyCount = 0;
    let hasUnknown = false;
    // Отметка, записанная в базу на этом проходе. Счётчики ниже считаются по
    // снимку localDocs, сделанному до сетевого вызова — без этой карты только что
    // выясненная заметка осталась бы «неизвестной» ещё на один проход.
    const resolvedVersions = new Map<string, number>();

    // 1. Identify unresolved linked documents whose lastSyncedCloudVersion is undefined
    const unresolvedDocs = localDocs.filter(
      d => Boolean(d.linkedCloudId) && d.lastSyncedCloudVersion === undefined && !d.localOnly
    );

    if (unresolvedDocs.length > 0) {
      if (!navigator.onLine) {
        hasUnknown = true;
      } else {
        try {
          const cloudDocVersions = await DocumentService.getCloudDocumentVersions(userId);
          const db = await getLocalDb(userId);
          const tx = db.transaction('documents', 'readwrite');
          for (const d of unresolvedDocs) {
            const fresh = await tx.store.get(d.id);
            if (!fresh) continue;
            const known = fresh.lastSyncedCloudVersion ?? cloudDocVersions.get(d.linkedCloudId!) ?? 0;
            if (fresh.lastSyncedCloudVersion === undefined) {
              await tx.store.put({ ...fresh, lastSyncedCloudVersion: known });
            }
            resolvedVersions.set(d.id, known);
          }
          await tx.done;
        } catch (err) {
          reportError(err, { action: 'getUnsyncedSummary_resolveCloudVersions', userId }, 'warning');
          hasUnknown = true;
        }
      }
    }

    // R2-027: счёт берётся по тем же строкам, откуда взята отметка
    // синхронизации. localDocs прочитан до сетевого вызова выше, и сохранение
    // в его середине давало сравнение currentVersion из старого снимка с
    // последней отметкой — счётчик врал на единицу. Когда разрешения не было,
    // между чтением и циклом нет ни одного await, и снимок свеж сам по себе.
    const docs = unresolvedDocs.length > 0
      ? await LocalDocumentService.getDocumentsByOwner(userId)
      : localDocs;

    for (const d of docs) {
      if (d.localOnly || d.isTooLargeForSync) {
        deviceOnlyCount++;
        continue;
      }
      if (!d.linkedCloudId) {
        unlinkedCount++;
        continue;
      }
      const lastSynced = d.lastSyncedCloudVersion ?? resolvedVersions.get(d.id);
      if (lastSynced === undefined) {
        hasUnknown = true;
        continue;
      }
      if ((d.currentVersion ?? 0) > lastSynced) {
        behindCount++;
      }
    }

    const deadCount = await this.getDeadCount(userId);

    return {
      unsyncedCount: behindCount + unlinkedCount,
      behindCount,
      unlinkedCount,
      deviceOnlyCount,
      hasUnknown,
      deadCount,
    };
  },

  async getUnsyncedCount(userId: string): Promise<number> {
    const summary = await this.getUnsyncedSummary(userId);
    return summary.unsyncedCount;
  },

  async syncPending(userId: string, opts?: { force?: boolean }): Promise<SyncPendingResult> {
    // SEC-8: Автосинк выключен по умолчанию: молчание = согласия нет.
    // opts.force обходит тумблер только для явного действия человека; фоновый
    // дренаж (возврат сети, сохранение) его не передаёт — при выключенной
    // синхронизации очередь не уходит.
    // PR-1: исключение — удаления: текста они не отправляют, а прямое удаление тумблер
    // не читает, и отложенное не ушло бы никогда.
    const deletesOnly = !opts?.force && !cloudSyncEnabled(userId);
    if (_syncInProgress.get(userId)) {
      return { drained: 0, failed: 0, skippedReason: 'in_progress' };
    }
    _syncInProgress.set(userId, true);

    try {
      const res = await _drainPendingQueue(userId, deletesOnly);
      if (!deletesOnly || res.skippedReason) return res;
      // DA-2 (дейлик 27.11, Н-2): «синхронизация выключена» — только когда не ушло
      // ничего. Ушли удаления — это проход, а не отказ: правки ждут включения.
      // Дейлик 29.11 (Н-4): «удаления отправлены» — только если хоть одно ушло; все
      // отклонены — это отказ (failed), его и называют вызывающие.
      if (res.drained > 0) return { ...res, deletesOnly: true };
      return res.failed > 0 ? res : { ...res, skippedReason: 'sync_disabled' };
    } finally {
      _syncInProgress.delete(userId); // [A-08] delete вместо set(false): очищаем Map, а не накапливаем false-записи
    }
  },

  async syncAllUnlinked(userId: string): Promise<SyncAllResult> {
    // SEC-8: Ручное действие пользователя («Отправить все заметки в облако»)
    // намеренно выполняется независимо от switch-настройки автосинка.
    // inProgress — уже идёт другая синхронизация, этот вызов ничего не сделал:
    // не «0 ошибок» и не «всё отправлено».
    if (_syncInProgress.get(userId)) return { synced: 0, failed: 0, inProgress: true };
    _syncInProgress.set(userId, true);

    try {
      // 1. Re-link first. A note whose link was lost still has its cloud copy, and
      // uploading it "unlinked" creates a second cloud document. Deliberately
      // not caught: if the cloud can't be read we must not upload blind, and
      // both callers surface the rejection to the user.
      const relinkRes = await CloudSyncService.relinkOrphanedDocuments(userId);
      const skippedIds = relinkRes?.skippedIds ?? [];
      const skippedSet = new Set(skippedIds);

      // 2. Resolve unknown cloud versions against cloud map
      await this.getUnsyncedSummary(userId);

      // 3. Collect work: any note that is not localOnly and where the cloud lacks
      // what the device has (unlinked or linked-but-behind).
      // L-2: A note whose relink was skipped because the document lock was held
      // must NOT be uploaded as an unlinked note on this pass. Doing so creates
      // a second cloud copy and splits history. Exclude skippedIds from toUpload.
      const localDocs = await LocalDocumentService.getDocumentsByOwner(userId);
      const notUploaded: string[] = [];
      const toUpload = localDocs.filter(d => {
        const status = syncStatusOf(d);
        if (status === 'local-only' || status === 'locked' || status === 'unreadable') { notUploaded.push(d.id); return false; }
        if (skippedSet.has(d.id)) return false;
        if (status === 'unlinked-new') return true;
        return (d.currentVersion ?? 0) > (d.lastSyncedCloudVersion ?? 0);
      });

      const results = await Promise.allSettled(toUpload.map(doc =>
        limit(() => StorageService.addCloudCopy(userId, doc.id))
      ));

      let synced = 0;
      const failedIds: string[] = [];
      const uploadedIds = new Set<string>();
      results.forEach((r, i) => {
        if (r.status === 'rejected') { failedIds.push(toUpload[i]!.id); return; }
        // AG-QUAR-1: пустой cloudId — не отказ. Так отвечают штатные ветки
        // addCloudCopy: работу забрал параллельный проход (жив lock) или
        // облачная копия удалена и ссылка уже снята. Обе прибрали за собой;
        // считать их провалом — занизить счётчик и поставить в очередь
        // работу, которой нет. Настоящий сбой приходит исключением.
        if (r.value && r.value !== CLOUD_COPY_LOCAL_ONLY && r.value !== CLOUD_COPY_TOMBSTONE) { synced++; uploadedIds.add(toUpload[i]!.id); }
      });

      // Failed uploads are put into the queue for subsequent retries.
      let notQueued = 0;
      for (const id of failedIds) {
        try {
          await SyncService.addToQueue(id, userId);
        } catch (e) {
          // Не встала в очередь — заметку никто не повторит: это отказ, а не «ждёт».
          notQueued++;
          reportError(e, { action: 'syncAllUnlinked_queueFailed', documentId: id });
        }
      }

      // 4. Drain the queue AFTER all producers (relink, background tasks, deletes, portraits).
      // Итог дренажа считаем по заметкам, а не по задачам: дренаж гонит и удаления, и портрет,
      // и по две задачи на заметку (ревью exec-2026-11-20). Заметка с задачей документа/версии
      // до дренажа: задача исчезла — отправлена, осталась — не ушла (ждёт или отказ).
      // Только что выгруженные напрямую уже в synced — их задачи (перелинковка) не считаем.
      // Удаление/портрет, оставшиеся в очереди, — тоже не ушли (failed), но в synced не идут.
      // До дренажа — те же задачи, что берёт дренаж (без карантина и чужого аккаунта): карантинную
      // он не трогает, и она висела бы «ошибкой» при каждом нажатии. После — все: задача, ушедшая
      // в карантин в этом проходе, осталась в очереди — не «отправлена».
      const snapshot = async (drainable: boolean) => {
        const tasks = (await (await getLocalDb(userId)).getAll('syncQueue')).filter(t =>
          !t.id.startsWith('lock_cloud_') &&
          (!drainable || (!t.dead && (t.ownerId === undefined || t.ownerId === userId))));
        const isNote = (t: (typeof tasks)[number]) => t.type === 'document' || t.type === 'version';
        return {
          notes: new Set(tasks.filter(isNote).map(t => t.documentId).filter(id => !uploadedIds.has(id))),
          other: new Set(tasks.filter(t => !isNote(t)).map(t => t.id)),
        };
      };
      const before = await snapshot(true);
      const drain = await _drainPendingQueue(userId);
      const after = await snapshot(false);
      const drained = [...before.notes].filter(id => !after.notes.has(id)).length;
      const waiting = [...before.notes].filter(id => after.notes.has(id)).length;
      const otherLeft = [...before.other].filter(id => after.other.has(id)).length;

      // S-19: Sync streak freezes with cloud
      await syncStreakFreezesWithCloud(userId).catch(e =>
        reportError(e, { action: 'syncStreakFreezes_syncAllUnlinked', userId })
      );

      // Не ушедшие из очереди (дренаж не шёл — офлайн, сейф заперт — или отказал) — не «0 ошибок».
      return {
        synced: synced + drained,
        failed: notQueued + waiting + otherLeft,
        skipped: notUploaded.length,
        skippedIds: notUploaded,
        queued: waiting,
        ...(drain.skippedReason ? { skippedReason: drain.skippedReason } : {}),
      };
    } finally {
      _syncInProgress.delete(userId);  // [A-08] delete instead of set(false)
    }
  },

  async syncOne(userId: string, localId: string): Promise<string> {
    if (!cloudSyncEnabled(userId)) return '';
    const cloudId = await StorageService.addCloudCopy(userId, localId);
    const result = (cloudId === CLOUD_COPY_LOCAL_ONLY || cloudId === CLOUD_COPY_TOMBSTONE) ? '' : (cloudId || '');
    if (result) {
      await this.removeQueueTasksForDocument(localId, userId);
    }
    return result;
  },

  async sweepOrphanedDocuments(userId: string, olderThanMs = 5 * 60 * 1000): Promise<{ enqueued: number }> {
    if (!userId || userId.startsWith('guest')) return { enqueued: 0 };
    if (!cloudSyncEnabled(userId)) return { enqueued: 0 };

    const db = await getLocalDb(userId);
    const queue = await db.getAll('syncQueue');
    // Строка замка — не задача: заметка «в очереди» только пока её правда ждут.
    // Иначе осколок замка от закрытой вкладки держал бы заметку вне ссыпа.
    const queuedDocIds = new Set(queue.filter(q => !q.id.startsWith('lock_cloud_')).map(q => q.documentId).filter(Boolean));

    const localDocs = await LocalDocumentService.getDocumentsByOwner(userId);
    const now = Date.now();
    const cutoff = now - olderThanMs;

    const orphans = localDocs.filter(d => {
      if (d.localOnly || d.unlinkedByTombstone || d._locked || d._decryptionError || d.isTooLargeForSync) return false;
      if (queuedDocIds.has(d.id)) return false;

      const noteTime = d.lastSessionAt || d.firstSessionAt || 0;
      if (noteTime <= 0 || noteTime >= cutoff) return false;

      const status = syncStatusOf(d);
      if (status === 'unlinked-new') return true;
      if (d.linkedCloudId && d.lastSyncedCloudVersion !== undefined && (d.currentVersion ?? 0) > d.lastSyncedCloudVersion) {
        return true;
      }
      return false;
    });

    if (orphans.length === 0) return { enqueued: 0 };

    let enqueued = 0;
    for (const doc of orphans) {
      try {
        await this.addToQueue(doc.id, userId);
        enqueued++;
      } catch (e) {
        reportError(e, { action: 'sweepOrphanedDocuments_enqueue', documentId: doc.id });
      }
    }

    return { enqueued };
  },

  async syncDocument(userId: string, localId: string): Promise<boolean> {
    const cloudId = await StorageService.addCloudCopy(userId, localId);
    // addCloudCopy returns '' when a concurrent sync holds the lock (no-op). Don't
    // clear this doc's queue items then — the pending edit would never be retried.
    // Also never delete the lock_cloud_ entry itself.
    if (!cloudId || cloudId === CLOUD_COPY_LOCAL_ONLY || cloudId === CLOUD_COPY_TOMBSTONE) return false;
    const db = await getLocalDb(userId);
    const queue = await db.getAll('syncQueue');
    const docTasks = queue.filter(p => p.documentId === localId && !p.id.startsWith('lock_cloud_'));
    if (docTasks.length > 0) {
      const tx = db.transaction('syncQueue', 'readwrite');
      await Promise.all(docTasks.map(p => tx.store.delete(p.id)));
      await tx.done;
    }
    return true;
  },

  /**
   * S1-6: единая точка забора заметок. Флаг выключен или сервер не знает
   * `rev` — старый путь (полная загрузка + сверка связанных); иначе —
   * страницы «всё после номера N» и курсор в базе аккаунта.
   */
  async pullNotes(
    userId: string,
    opts?: { getActiveDocumentId?: () => string | null },
  ): Promise<PullNotesResult> {
    if (_revUnavailableSessions.has(userId) || !(await syncPullByRevEnabled(userId))) {
      return announceNotesPulled(userId, await SyncService.pullNotesOldPath(userId));
    }
    try {
      const res = await CloudSyncService.pullNotesByRev(userId, opts);
      if (!res.locked) {
        if (res.downloaded + res.reconciled > 0) announceQueueChange();
        announceNotesPulled(userId, res); // намеренно: возвращает тот же res — его поля читают вызывающие pullNotes
        await syncStreakFreezesWithCloud(userId).catch(e =>
          reportError(e, { action: 'syncStreakFreezes_pullNotes', userId })
        );
      }
      return res;
    } catch (e) {
      if (e instanceof RevUnavailableError) {
        _revUnavailableSessions.add(userId);
        reportError(e, { action: 'pullNotes_rev_unavailable', userId }, 'warning');
        // Сервер не знает rev — прежний курсор ничего не значит: колонку могли
        // снять и вернуть с новой последовательностью. С нуля безопаснее, чем
        // пропустить строки с номерами меньше сохранённого курсора.
        await clearSyncRevCursor(userId).catch(cursorErr =>
          reportError(cursorErr, { action: 'pullNotes_rev_unavailable_cursor', userId }, 'warning'),
        );
        return announceNotesPulled(userId, await SyncService.pullNotesOldPath(userId));
      }
      throw e;
    }
  },

  /**
   * S1-13: сервер этой сессии ответил 42703 (0045 не применена) — забор по
   * rev невозможен до перезагрузки. Видимость в этом случае идёт старой
   * проверкой курсора (два `limit 1`), а не полным проходом.
   */
  isRevPullUnavailable(userId: string): boolean {
    return _revUnavailableSessions.has(userId);
  },

  /**
   * Старый путь забора — ровно как в 0.10.x на входах «вход / сеть вернулась /
   * сейф открыт»: только полная загрузка отсутствующих. Сверка связанных в
   * 0.10.x шла лишь с проверкой курсора на видимости (checkAndSyncCursor) —
   * сюда её добавлять нельзя (S1-14). Побочные эффекты (заморозки серии,
   * announce) уже внутри обёртки downloadAllFromCloud.
   */
  async pullNotesOldPath(userId: string): Promise<PullNotesResult> {
    const dl = await SyncService.downloadAllFromCloud(userId);
    return {
      downloaded: dl.downloaded,
      reconciled: 0,
      skipped: dl.skipped,
      corrupted: 0,
      failed: dl.failed,
      ...(dl.locked ? { locked: true } : {}),
      documentsRev: 0,
      versionsRev: 0,
      deferred: 0,
    };
  },

  async downloadAllFromCloud(
    userId: string,
    opts?: { onProgress?: (current: number, total: number) => void }
  ): Promise<{ downloaded: number; skipped: number; failed: number; locked?: boolean; incomplete?: boolean }> {
    // The download itself lives in CloudSyncService so that
    // restoreMissingDocuments can share it without importing this module back
    // (import/no-cycle). This wrapper adds what only the sync layer owns.
    const res = await CloudSyncService.downloadAllFromCloud(userId, opts);
    if (res.downloaded > 0) announceQueueChange();

    if (!res.locked) {
      // S-19: Sync streak freezes with cloud so device B picks up freezes from device A
      await syncStreakFreezesWithCloud(userId).catch(e =>
        reportError(e, { action: 'syncStreakFreezes_downloadAllFromCloud', userId })
      );
    }
    return res;
  },

  async reconcileLinkedDocuments(
    userId: string,
    opts?: { getActiveDocumentId?: () => string | null }
  ): Promise<ReconcileSummary> {
    const res = await CloudSyncService.reconcileLinkedDocuments(userId, opts);
    if (res.reconciled > 0) announceQueueChange();
    return res;
  },

};

async function _drainPendingQueue(userId: string, deletesOnly = false): Promise<SyncPendingResult> {
  // D1-3: офлайн — пауза, а не попытка. Каждый фон 120 с бросал «Not connected
  // to cloud» (транзиентная), и через 10 проходов задачи уходили в карантин.
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { drained: 0, failed: 0, skippedReason: 'offline' };
  }
  const db = await getLocalDb(userId);
  const queue = await db.getAll('syncQueue');
  // SB-1: снимок задач, по которому решается, что снимать с очереди после
  // выгрузки. Задача документа лежит под детерминированным ключом
  // `sync_<documentId>`, поэтому правка, сохранённая во время полёта, попадает
  // ровно в ту строку, которую дренаж собирается удалить.
  const snapshot = new Map(queue.map(item => [item.id, item]));

  // A task belongs to the account that created it. Draining someone else's —
  // after an account switch, a multi-tab race or a crash recovery — would upload
  // or DELETE their cloud documents under this user. Tasks predating the owner
  // field have no stamp and are treated as this user's: they can only have come
  // from this device's own earlier session.
  const foreign = queue.filter(item => item.ownerId !== undefined && item.ownerId !== userId);
  if (foreign.length > 0 && !deletesOnly) {
    reportError(
      new Error(`Sync queue holds ${foreign.length} task(s) belonging to another account`),
      { action: 'drainPendingQueue_foreignOwner', count: foreign.length },
      'warning',
    );
  }

  const pending = queue.filter(item => {
    if (item.id.startsWith('lock_cloud_')) return false;
    if (item.dead) return false; // AUDIT-H4: карантинные задачи не дренируются
    if (item.ownerId !== undefined && item.ownerId !== userId) return false;
    return !deletesOnly || item.type === 'delete';
  });

  if (pending.length === 0) return { drained: 0, failed: 0 };

  // F-1: заперт сейф — выгружать нечем. Документы и портрет ждут ключа без
  // попыток и без красного в журнале; удаления не шифруются и уходят.
  const vaultLocked = isVaultLocked(userId);
  const deleteTasks = pending.filter(p => p.type === 'delete');
  const portraitTasks = vaultLocked ? [] : pending.filter(p => p.type === 'portrait');
  const docTasks = vaultLocked ? [] : pending.filter(p => p.type === 'document' || p.type === 'version');
  if (vaultLocked && pending.length > deleteTasks.length) {
    logger.info('drainPendingQueue', 'Sync paused: vault is locked', { waiting: pending.length - deleteTasks.length });
  }
  const pendingBumps: Promise<void>[] = [];
  // N-52: сбой записи счётчика попыток не должен уронить весь проход — иначе
  // уже выгруженные задачи не уберутся из очереди и уйдут в облако ещё раз.
  const bump = (taskId: string, reason: unknown) => {
    pendingBumps.push(bumpAttempts(taskId, reason, userId).catch(e => reportError(e, { action: 'drainPendingQueue_bumpAttempts', taskId })));
  };

  const syncedIds: string[] = [];

  // 1. Process delete tasks
  if (deleteTasks.length > 0) {
    const deleteResults = await Promise.allSettled(deleteTasks.map(task =>
      limit(async () => {
        // Задача до 0.11.27: «Восстановить» её не снимало, и она снесла бы восстановленное.
        // Снимаем не исполняя — заметка видна, удалить её можно ещё раз.
        if (!task.revocable) {
          reportError(new Error('Pre-0.11.27 removal dropped'), { action: 'drainPendingQueue_oldRemoval', documentId: task.documentId }, 'warning');
          return task.id;
        }
        // PR-1: замок облачной строки — общий со скачиванием и восстановлением. Занят —
        // задача ждёт следующего прохода.
        return withDocumentLock<string | null>(task.documentId, async () => {
          if (!(await db.get('syncQueue', task.id))) return null; // сняли восстановлением
          // Удаление снимает локальную строку той же транзакцией, что ставит задачу
          // (SB-2). Строка на устройстве есть — заметку вернули, задача устарела.
          const alive = (await db.getAll('documents')).some(d => d.linkedCloudId === task.documentId || d.uuid === task.documentId);
          if (alive) {
            reportError(new Error('Stale removal dropped: the note is alive on this device'), { action: 'drainPendingQueue_staleRemoval', documentId: task.documentId }, 'warning');
            return task.id;
          }
          // Подозрение 2 дейлика 30.11: удаление из корзины, а в облаке заметка уже не в
          // корзине — её восстановили на другом устройстве; восстановление сильнее.
          // Сбой чтения облака — исключение (задача ждёт повтора), а не «можно сносить».
          if (task.fromTrash && await CloudSyncService.isRestoredInCloud(userId, task.documentId)) {
            reportError(new Error('Removal dropped: the note was restored on another device'), { action: 'drainPendingQueue_restoredElsewhere', documentId: task.documentId }, 'warning');
            return task.id;
          }
          await CloudSyncService.removeCloudCopy(userId, task.documentId);
          return task.id;
        }, { queueOnHeld: false, onLockHeld: () => null, ownerId: userId });
      })
    ));
    for (const r of deleteResults) {
      if (r.status === 'fulfilled') {
        if (r.value !== null) syncedIds.push(r.value);
      } else {
        logger.error('drainPendingQueue_delete', 'Delete sync failed', { reason: String(r.reason) });
        const idx = deleteResults.indexOf(r);
        if (idx >= 0) bump(deleteTasks[idx]!.id, r.reason);
      }
    }
  }

  // 2. Process portrait tasks. Calls CloudSyncService (also core), not
  // AIProfileService (features/ai) — core must not import from features/
  // (ARCHITECTURE.md), even via dynamic import (eslint catches that too).
  if (portraitTasks.length > 0) {
    const portraitResults = await Promise.allSettled(portraitTasks.map(task =>
      limit(async () => {
        if (task.documentId !== userId) {
          logger.warn('drainPendingQueue_portrait', 'Skipping portrait task for mismatching user ID', { taskDocId: task.documentId, currentUserId: userId });
          return task.id;
        }
        await CloudSyncService.syncPortraitToCloud(task.documentId);
        return task.id;
      })
    ));
    for (const r of portraitResults) {
      if (r.status === 'fulfilled') {
        syncedIds.push(r.value);
      } else {
        logger.error('drainPendingQueue_portrait', 'Portrait sync failed', { reason: String(r.reason) });
        const idx = portraitResults.indexOf(r);
        if (idx >= 0) bump(portraitTasks[idx]!.id, r.reason);
      }
    }
  }

  // 3. Process document/version tasks
  if (docTasks.length > 0) {
    // Same rule as syncAllUnlinked: never upload a note whose link may only be
    // missing. If the check itself can't run, leave the queue alone and retry
    // on the next pass — a stuck task is recoverable, a duplicate cloud doc is
    // not.
    let skippedSet = new Set<string>();
    try {
      const relinkRes = await CloudSyncService.relinkOrphanedDocuments(userId);
      // Тот же приём, что в syncAllUnlinked: результат читается через `?.`.
      // Вызывающий не должен падать на форме ответа — TypeError здесь оставил
      // бы очередь недренированной, а документ незагруженным.
      skippedSet = new Set(relinkRes?.skippedIds ?? []);
      if ((relinkRes?.relinked ?? 0) > 0) {
        const currentQueue = await db.getAll('syncQueue');
        for (const item of currentQueue) {
          if (snapshot.has(item.id)) {
            snapshot.set(item.id, item);
          }
        }
      }
    } catch (e) {
      logger.error('drainPendingQueue', 'Skipping uploads: could not verify cloud links', { reason: String(e) });
      if (syncedIds.length > 0) await _clearQueueItemsIfUnchanged(syncedIds, snapshot, userId);
      return { drained: syncedIds.length, failed: docTasks.length };
    }

    const eligibleDocTasks = docTasks.filter(p => !skippedSet.has(p.documentId));
    const documentIds = [...new Set(eligibleDocTasks.map(p => p.documentId))];
    const pendingByDoc = new Map<string, typeof docTasks>();
    for (const p of eligibleDocTasks) {
      const arr = pendingByDoc.get(p.documentId);
      if (arr) arr.push(p); else pendingByDoc.set(p.documentId, [p]);
    }

    const results = await Promise.allSettled(documentIds.map(localId =>
      limit(() => StorageService.addCloudCopy(userId, localId).then(cloudId => {
        if (!cloudId || cloudId === CLOUD_COPY_LOCAL_ONLY || cloudId === CLOUD_COPY_TOMBSTONE) return [];
        return (pendingByDoc.get(localId) ?? []).map(p => p.id);
      }))
    ));

    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      if (r.status === 'fulfilled') syncedIds.push(...r.value);
      else {
        logger.error('drainPendingQueue', 'Sync failed', { reason: String(r.reason) });
        // У документа может быть несколько задач — карантиним все его задачи.
        const localId = documentIds[i]!;
        for (const t of (pendingByDoc.get(localId) ?? [])) bump(t.id, r.reason);
      }
    }
  }

  // Сначала зафиксировать выгруженное, потом дождаться штрафов неудачным.
  let keptStale = 0;
  if (syncedIds.length > 0) {
    const { kept } = await _clearQueueItemsIfUnchanged(syncedIds, snapshot, userId);
    keptStale = kept.length;
    if (kept.length > 0) {
      // Правка пришла, пока выгрузка была в полёте: задачу не снимаем, следующий
      // проход унесёт и новую версию.
      logger.info('drainPendingQueue', 'Kept queue tasks re-enqueued during upload', { ids: kept });
    }
    if (syncedIds.length > kept.length) announceQueueChange();
  }

  if (pendingBumps.length > 0) await Promise.all(pendingBumps);

  return {
    drained: syncedIds.length - keptStale,
    failed: pendingBumps.length,
    ...(vaultLocked && pending.length > deleteTasks.length ? { skippedReason: 'vault_locked' as const } : {}),
  };
}

// SB-1: снимает с очереди только те задачи, которые с момента снимка не
// менялись. Чтение и удаление — одна транзакция IndexedDB, так что между
// проверкой и удалением вклиниться нельзя. Задача, переставленная во время
// полёта (у неё свежий `updatedAt`, см. syncQueueOps), остаётся: её версия ещё
// не в облаке, и следующий проход её унесёт.
async function _clearQueueItemsIfUnchanged(
  ids: string[],
  snapshot: Map<string, { createdAt: number; updatedAt?: number | undefined }>,
  ownerId?: string,
): Promise<{ cleared: string[]; kept: string[] }> {
  const db = await getLocalDb(ownerId);
  const tx = db.transaction('syncQueue', 'readwrite');
  const cleared: string[] = [];
  const kept: string[] = [];
  for (const id of ids) {
    const row = await tx.store.get(id);
    const seen = snapshot.get(id);
    if (!row || !seen) {
      // Строки уже нет (или её не было в снимке) — удалять нечего.
      if (row && !seen) kept.push(id);
      continue;
    }
    if (row.createdAt === seen.createdAt && (row.updatedAt ?? 0) === (seen.updatedAt ?? 0)) {
      await tx.store.delete(id);
      cleared.push(id);
    } else {
      kept.push(id);
    }
  }
  await tx.done;
  return { cleared, kept };
}
