// src/features/ai/services/AIDerivedDataSyncService.ts
import { getLocalDb } from '../../../core/storage/localDb';
import { DataProvider } from '../../../core/data';
import type { ProviderRecord } from '../../../core/data/types';
import { getEncryptionEnabled } from '../../../core/crypto/cryptoHelpers';
import { getSessionKey } from '../../../core/crypto/encrypt';
import { LocalStoreSyncService, SUPPORTED_LOCAL_STORES, getLocalStoreRecordCounts } from '../../../core/services/LocalStoreSyncService';
import { saveSummaryToCloud } from './AISummaryService';
import { saveEmbeddingToCloud } from './AIEmbeddingService';
import { reportError } from '../../../shared/errors/reportError';
import { canonicalDocumentId } from '../utils/canonicalDocumentId';
import { isExcludedFromAI } from '../utils/isExcludedFromAI';
import { canUploadDerivatives, LOCAL_ONLY_DOCUMENT } from './derivativeUpload';
import { invalidateEmbeddingIndexCache } from '../../../core/services/embeddingIndexCache';
import { applyAiWipeMark } from './aiWipeMark';
import { derivedWriteGuard } from '../../../core/ai/derivedGeneration';
import { putDerived } from '../../../core/ai/derivedWrite';

export interface DerivedSyncProgress {
  phase: 'summaries' | 'embeddings' | 'stores';
  current: number;
  total: number;
}

/** Производные, за которыми не стоит заметки ни на устройстве, ни в облаке. */
export interface OrphanSurvey {
  summaries: string[];
  embeddings: string[];
  /** S-46 (R6Q-043): строки в облаке, чья заметка там снята надгробием. */
  cloudSummaries: string[];
  cloudEmbeddings: string[];
  /** false — облако недоступно, и вывод о сиротстве делать нельзя. */
  cloudChecked: boolean;
}

export interface DerivedSyncResult {
  /** `orphaned` — разборы, за которыми не стоит заметки: отправлять нечего. */
  summaries: { synced: number; failed: number; orphaned: number };
  embeddings: { synced: number; failed: number; orphaned: number };
  stores: { synced: number; failed: number; skippedOversized: number; yielded: number };
  totalSynced: number;
  totalFailed: number;
  skippedLocked: boolean;
}

/** Одно семейство в сверке. `null` — не удалось посчитать; это не ноль. */
export interface DriftFamily {
  /** Записи на устройстве, которые выгрузка примет. */
  local: number | null;
  cloud: number | null;
}

export interface DerivedDrift {
  /** Заметки, доступные ИИ: с чем сравнивать число векторов. */
  notes: number | null;
  /** `orphaned` — без заметки, отправке не подлежат. */
  summaries: DriftFamily & { orphaned: number | null };
  /** `oversized` — не влезли в строку облака и там не появятся. */
  embeddings: DriftFamily & { orphaned: number | null; oversized: number | null };
  stores: DriftFamily;
}

/**
 * S-47: id облачных производных, чья заметка в облаке подтверждённо под
 * надгробием. Заметки, известные устройству или живые в облаке (`known`), не
 * проверяются и не возвращаются.
 */
async function confirmedTombstoned(userId: string, ids: string[], known: Set<string>): Promise<string[]> {
  const candidates = ids.filter(id => !known.has(id));
  if (candidates.length === 0) return [];
  const dead = new Set(await DataProvider.listTombstonedDocumentUuids(userId, candidates));
  return candidates.filter(id => dead.has(id));
}

/** Облачные строки под надгробиями — из облака; отказ не считается удалённым. */
async function deleteCloudTombstoned(
  userId: string,
  survey: Pick<OrphanSurvey, 'cloudSummaries' | 'cloudEmbeddings'>,
): Promise<{ summaries: number; embeddings: number; failed: number }> {
  let summaries = 0;
  let embeddings = 0;
  let failed = 0;
  for (const id of survey.cloudSummaries) {
    try { await DataProvider.deleteSummary(userId, id); summaries++; } catch (e) { failed++; reportError(e, { action: 'deleteOrphanedDerivatives_cloudSummary' }, 'warning'); }
  }
  for (const id of survey.cloudEmbeddings) {
    try { await DataProvider.deleteEmbedding(userId, id); embeddings++; } catch (e) { failed++; reportError(e, { action: 'deleteOrphanedDerivatives_cloudEmbedding' }, 'warning'); }
  }
  return { summaries, embeddings, failed };
}

/** R6Q-043: та же уборка из прохода выгрузки одного семейства. */
async function sweepCloudTombstoned(userId: string, family: 'summaries' | 'embeddings'): Promise<void> {
  try {
    const survey = await AIDerivedDataSyncService.findOrphanedDerivatives(userId);
    if (!survey.cloudChecked) return;
    await deleteCloudTombstoned(userId, {
      cloudSummaries: family === 'summaries' ? survey.cloudSummaries : [],
      cloudEmbeddings: family === 'embeddings' ? survey.cloudEmbeddings : [],
    });
  } catch (e) {
    reportError(e, { action: 'sweepCloudTombstoned', family }, 'warning');
  }
}

export const AIDerivedDataSyncService = {
  /**
   * Syncs all local summaries to cloud storage.
   * Explicit manual / backfill pass: exempt from auto_sync_enabled toggle.
   */
  async syncAllSummaries(
    userId: string,
    onProgress?: (current: number, total: number) => void
  ): Promise<{ synced: number; failed: number; orphaned: number; skippedLocked: boolean }> {
    if (!userId) return { synced: 0, failed: 0, orphaned: 0, skippedLocked: false };
    if (getEncryptionEnabled(userId) && !getSessionKey()) {
      return { synced: 0, failed: 0, orphaned: 0, skippedLocked: true };
    }

    const db = await getLocalDb(userId);
    const summaries = await db.getAll('aiSummaries');
    let synced = 0;
    let failed = 0;
    let orphaned = 0;

    for (let i = 0; i < summaries.length; i++) {
      const summary = summaries[i]!;
      onProgress?.(i + 1, summaries.length);
      // Ревью 03.12 (M1, DA-1): список снят в начале прохода; «Удалить все данные ИИ»
      // на другом устройстве могло стереть здешние копии посреди него (быстрая полоса
      // сверила отметку). Стёртое здесь не выгружается.
      try {
        if (!(await db.get('aiSummaries', summary.documentId))) continue;
        // Аудит 13.12 (подозрение 2): стирание пришло, пока строка шифруется и едет.
        // Ревью 0.11.57: пропуск (стёрто, разбор обновился) — не «выгружено».
        if (await saveSummaryToCloud(userId, summary, derivedWriteGuard(userId, [summary.documentId]))) synced++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('ENCRYPT_REQUIRED') || msg.includes('LOCKED')) {
          return { synced, failed, orphaned, skippedLocked: true };
        }
        // За разбором не стоит заметки: её удалили, а разбор остался. Отправлять
        // нечего — политика доступа такую строку и не примет, — но это пропуск,
        // а не сбой: сыпать красным в журнал и пугать человека тут не за что.
        if (msg.startsWith('NO_CANONICAL_ID')) {
          orphaned++;
          continue;
        }
        // Заметка снята с облака — разбор остаётся на устройстве по её выбору.
        if (msg.startsWith(LOCAL_ONLY_DOCUMENT)) continue;
        failed++;
        reportError(err, { action: 'syncAllSummaries_doc', docId: summary.documentId });
      }
    }

    // R6Q-043 / S-47: хвосты в облаке под надгробиями убираются и отсюда, а не
    // только кнопкой в настройках — у давно перенесённых аккаунтов они иначе
    // лежат вечно. Отказ сверки — пропуск, не сбой выгрузки.
    await sweepCloudTombstoned(userId, 'summaries');
    return { synced, failed, orphaned, skippedLocked: false };
  },

  /**
   * Syncs all local vector embeddings to cloud storage.
   * Explicit manual / backfill pass: exempt from auto_sync_enabled toggle.
   */
  async syncAllEmbeddings(
    userId: string,
    onProgress?: (current: number, total: number) => void
  ): Promise<{ synced: number; failed: number; orphaned: number; skippedLocked: boolean }> {
    if (!userId) return { synced: 0, failed: 0, orphaned: 0, skippedLocked: false };
    if (getEncryptionEnabled(userId) && !getSessionKey()) {
      return { synced: 0, failed: 0, orphaned: 0, skippedLocked: true };
    }

    const db = await getLocalDb(userId);
    const embeddings = await db.getAll('aiEmbeddings');
    let synced = 0;
    let failed = 0;
    let orphaned = 0;

    for (let i = 0; i < embeddings.length; i++) {
      const emb = embeddings[i]!;
      onProgress?.(i + 1, embeddings.length);
      // Ревью 03.12 (M1, DA-1): список снят в начале прохода; «Удалить все данные ИИ»
      // на другом устройстве могло стереть здешние копии посреди него (быстрая полоса
      // сверила отметку). Стёртое здесь не выгружается.
      try {
        if ((await db.getKey('aiEmbeddings', emb.documentId)) === undefined) continue;
        const guard = derivedWriteGuard(userId, [emb.documentId]);
        const { skipped } = await saveEmbeddingToCloud(userId, emb, guard);
        // аудит 13.12: стёрто в пути — отметку «выгружен» не ставим
        if (!(await putDerived(db, 'aiEmbeddings', skipped ? { ...emb, cloudSkipped: true } : { ...emb, cloudSyncedAt: Date.now() }, guard, emb.documentId, { over: emb }))) continue;
        if (!skipped) synced++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('ENCRYPT_REQUIRED') || msg.includes('LOCKED')) {
          return { synced, failed, orphaned, skippedLocked: true };
        }
        // За вектором не стоит заметки — тот же случай, что и у разборов:
        // пропуск, а не сбой.
        if (msg.startsWith('NO_CANONICAL_ID')) {
          orphaned++;
          continue;
        }
        if (msg.startsWith(LOCAL_ONLY_DOCUMENT)) continue;
        failed++;
        reportError(err, { action: 'syncAllEmbeddings_doc', docId: emb.documentId });
      }
    }

    await sweepCloudTombstoned(userId, 'embeddings');
    return { synced, failed, orphaned, skippedLocked: false };
  },

  /**
   * Comprehensive derived data upload pass covering all three families:
   * 1. Summaries
   * 2. Embeddings
   * 3. 13 Local Stores
   *
   * Idempotent and resumable. Refuses to upload if vault is locked.
   */
  async syncAllDerivedData(
    userId: string,
    onProgress?: (progress: DerivedSyncProgress) => void
  ): Promise<DerivedSyncResult> {
    const result: DerivedSyncResult = {
      summaries: { synced: 0, failed: 0, orphaned: 0 },
      embeddings: { synced: 0, failed: 0, orphaned: 0 },
      stores: { synced: 0, failed: 0, skippedOversized: 0, yielded: 0 },
      totalSynced: 0,
      totalFailed: 0,
      skippedLocked: false,
    };

    // Итоги считаются на каждом выходе, а не только на удачном. Иначе проход,
    // прерванный на середине, возвращает «отправлено 0» при сорока уехавших
    // сводках — то есть сделанную работу человек не видит и делает её заново.
    const finish = (): DerivedSyncResult => {
      result.totalSynced = result.summaries.synced + result.embeddings.synced + result.stores.synced;
      result.totalFailed = result.summaries.failed + result.embeddings.failed + result.stores.failed;
      return result;
    };

    if (!userId) return finish();

    if (getEncryptionEnabled(userId) && !getSessionKey()) {
      result.skippedLocked = true;
      return finish();
    }

    // 0054: разборы, стёртые «Удалить все данные ИИ» на другом устройстве, не
    // выгружаются обратно — сначала сверка отметки. Нет ответа — отказ, не выгрузка.
    if (!(await applyAiWipeMark(userId))) throw new Error('AI_WIPE_MARK_UNKNOWN');

    // 1. Sync summaries
    const summariesRes = await this.syncAllSummaries(userId, (cur, tot) => {
      onProgress?.({ phase: 'summaries', current: cur, total: tot });
    });
    result.summaries.synced = summariesRes.synced;
    result.summaries.failed = summariesRes.failed;
    result.summaries.orphaned = summariesRes.orphaned;
    if (summariesRes.skippedLocked) {
      result.skippedLocked = true;
      return finish();
    }

    // 2. Sync embeddings
    const embeddingsRes = await this.syncAllEmbeddings(userId, (cur, tot) => {
      onProgress?.({ phase: 'embeddings', current: cur, total: tot });
    });
    result.embeddings.synced = embeddingsRes.synced;
    result.embeddings.failed = embeddingsRes.failed;
    result.embeddings.orphaned = embeddingsRes.orphaned;
    if (embeddingsRes.skippedLocked) {
      result.skippedLocked = true;
      return finish();
    }

    // 3. Sync 13 local stores
    const storesRes = await LocalStoreSyncService.syncAllLocalStores(userId);
    result.stores.synced = storesRes.synced;
    result.stores.failed = storesRes.failed;
    result.stores.skippedOversized = storesRes.skippedOversized;
    result.stores.yielded = storesRes.yielded;
    if (storesRes.skippedLocked) {
      result.skippedLocked = true;
      return finish();
    }

    return finish();
  },

  /**
   * Разборы и векторы, за которыми не стоит заметки — ни на устройстве, ни в
   * облаке.
   *
   * Такие остаются после удаления заметки по старой логике: она сносила
   * локальные производные, но облачные копии и часть локальных семейств не
   * трогала. Отправить их нельзя (политика доступа требует заметку), и лежат
   * они мёртвым грузом.
   *
   * ОБЛАЧНАЯ СВЕРКА ОБЯЗАТЕЛЬНА, и это главное здесь. «Заметки нет на
   * устройстве» и «заметки нет вообще» — разные вещи: на втором устройстве
   * локально лежит часть архива, и уборка по одному локальному признаку снесла
   * бы разборы живых заметок. Если облако недоступно, проход не возвращает
   * ничего: лучше не убрать, чем убрать лишнее.
   */
  async findOrphanedDerivatives(userId: string): Promise<OrphanSurvey> {
    const empty: OrphanSurvey = { summaries: [], embeddings: [], cloudSummaries: [], cloudEmbeddings: [], cloudChecked: false };
    if (!userId || userId.startsWith('guest_')) return empty;

    let known: Set<string>;
    let cloudSummaries: string[];
    let cloudEmbeddings: string[];
    const db = await getLocalDb(userId);
    const documents = await db.getAll('documents');
    try {
      const cloudDocs = await DataProvider.getUserDocuments(userId);
      known = new Set(
        cloudDocs.map((d: ProviderRecord) => String((d as { uuid?: unknown; id?: unknown }).uuid ?? (d as { id?: unknown }).id ?? ''))
          .filter(Boolean),
      );
      for (const doc of documents) {
        known.add(doc.id);
        if (doc.uuid) known.add(doc.uuid);
      }
      const summaryIds = await DataProvider.listSummaryDocumentIds(userId);
      const embeddingIds = await DataProvider.listEmbeddingDocumentIds(userId);
      // S-47: пустой список заметок при живых производных — не «заметок нет»:
      // так выглядит и ответ 200 с пустым телом, и обрезанная страница. По
      // такому списку сиротой выглядит каждая производная; удалять нельзя.
      if (cloudDocs.length === 0 && (summaryIds.length > 0 || embeddingIds.length > 0)) {
        reportError(new Error('EMPTY_NOTES_LISTING: cloud derivatives exist but the notes listing is empty'),
          { action: 'findOrphanedDerivatives_emptyListing', summaries: summaryIds.length, embeddings: embeddingIds.length }, 'warning');
        return empty;
      }
      // S-46 (R6Q-043) / S-47: облачная строка удаляется только под
      // ПОДТВЕРЖДЁННЫМ надгробием (`deleted_at` у заметки стоит), и никогда —
      // у заметки, известной этому устройству. «Нет в списке живых» само по
      // себе доказательством не было: обрезанный или пустой список сносил
      // разборы живых заметок.
      cloudSummaries = await confirmedTombstoned(userId, summaryIds, known);
      cloudEmbeddings = await confirmedTombstoned(userId, embeddingIds, known);
    } catch (e) {
      reportError(e, { action: 'findOrphanedDerivatives_cloudList' }, 'warning');
      return empty;
    }

    const isOrphan = (r: { documentId: string; documentUuid?: string | undefined }): boolean =>
      !known.has(r.documentId) && !(r.documentUuid !== undefined && known.has(r.documentUuid));

    const summaries = (await db.getAll('aiSummaries')).filter(isOrphan).map(r => r.documentId);
    const embeddings = (await db.getAll('aiEmbeddings')).filter(isOrphan).map(r => r.documentId);

    return { summaries, embeddings, cloudSummaries, cloudEmbeddings, cloudChecked: true };
  },

  /**
   * Убирает найденные сироты с устройства, а облачные хвосты под надгробиями —
   * из облака (S-46).
   *
   * Опись делается заново, а не берётся готовой: между показом числа человеку и
   * нажатием могла приехать синхронизация, и удалять по устаревшему списку
   * значит удалять то, что уже перестало быть сиротой.
   */
  async deleteOrphanedDerivatives(userId: string): Promise<{ summaries: number; embeddings: number; failed: number; cloudChecked: boolean }> {
    const survey = await AIDerivedDataSyncService.findOrphanedDerivatives(userId);
    // Повторная опись не состоялась (облако не прочиталось) — это отказ, а не «убрано 0».
    if (!survey.cloudChecked) return { summaries: 0, embeddings: 0, failed: 0, cloudChecked: false };

    const db = await getLocalDb(userId);
    let summaries = 0;
    let embeddings = 0;
    let localFailed = 0;
    for (const id of survey.summaries) {
      try { await db.delete('aiSummaries', id); summaries++; } catch (e) { localFailed++; reportError(e, { action: 'deleteOrphanedDerivatives_localSummary' }, 'warning'); }
    }
    for (const id of survey.embeddings) {
      try { await db.delete('aiEmbeddings', id); embeddings++; } catch (e) { localFailed++; reportError(e, { action: 'deleteOrphanedDerivatives_localEmbedding' }, 'warning'); }
    }
    // X-5: удалённые векторы не должны остаться в памяти хода.
    if (embeddings > 0) invalidateEmbeddingIndexCache();
    // S-46: облачные хвосты под надгробиями; отказ не считается удалённым.
    const cloud = await deleteCloudTombstoned(userId, survey);
    return { summaries: summaries + cloud.summaries, embeddings: embeddings + cloud.embeddings, failed: cloud.failed + localFailed, cloudChecked: true };
  },

  /**
   * Сверка «на устройстве / в облаке» по трём семействам производных (drift-1).
   *
   * На устройстве считаются только ОТПРАВЛЯЕМЫЕ записи — тем же правилом, что
   * и выгрузка (`canonicalDocumentId`). Разбор удалённой заметки отправить
   * нельзя, и, посчитай мы его, панель вечно показывала бы расхождение, которое
   * нечем закрыть, — такую панель перестают читать. Сироты идут своим числом.
   *
   * `null` везде значит «не удалось посчитать», а не ноль (K-4/N-85): ноль
   * интерфейс читает как «данных нет». Каждое чтение отказывает отдельно —
   * недоступное облако не прячет числа устройства, и наоборот.
   *
   * Только по явному действию человека, не по таймеру: опрос на таймере уже
   * однажды выбрал дневную квоту чтений.
   */
  async getDerivedDrift(userId: string): Promise<DerivedDrift> {
    const orNull = async (action: string, read: () => Promise<number>): Promise<number | null> => {
      try {
        return await read();
      } catch (e) {
        reportError(e, { action }, 'warning');
        return null;
      }
    };

    const readLocal = async () => {
      try {
        const db = await getLocalDb(userId);
        // ponytail: getAll тянет векторы целиком (десятки МБ на больших архивах);
        // если станет заметно — курсор по записям без удержания массива.
        const [documents, summaries, embeddings] = await Promise.all([
          db.getAll('documents'), db.getAll('aiSummaries'), db.getAll('aiEmbeddings'),
        ]);
        const docById = new Map(documents.map(d => [d.id, d]));
        type Rec = { documentId: string; documentUuid?: string | undefined };
        const orphan = (r: Rec) => canonicalDocumentId(r, docById.get(r.documentId)) === null;
        // Производные заметок, снятых с облака, выгрузка пропускает — и здесь
        // они не отправляемые и не сироты, а просто местные.
        const sendable = (r: Rec) => !orphan(r) && canUploadDerivatives(docById.get(r.documentId));

        const sendableSummaries = summaries.filter(sendable).length;
        const sendableEmbeddings = embeddings.filter(sendable);
        // Вектор, не влезший в строку облака, там и не появится — это не сбой.
        const oversized = sendableEmbeddings.filter(e => e.cloudSkipped).length;
        return {
          notes: documents.filter(d => !isExcludedFromAI(d)).length,
          summaries: { local: sendableSummaries, orphaned: summaries.filter(orphan).length },
          embeddings: {
            local: sendableEmbeddings.length - oversized,
            orphaned: embeddings.filter(orphan).length,
            oversized,
          },
        };
      } catch (e) {
        reportError(e, { action: 'getDerivedDrift_local' }, 'warning');
        return {
          notes: null,
          summaries: { local: null, orphaned: null },
          embeddings: { local: null, orphaned: null, oversized: null },
        };
      }
    };

    const [local, localStores, cloudSummaries, cloudEmbeddings, cloudStores] = await Promise.all([
      readLocal(),
      // Свой reportError внутри: отказ чтения возвращается как null.
      getLocalStoreRecordCounts(),
      orNull('getDerivedDrift_cloudSummaries', () => DataProvider.countSummaries(userId)),
      orNull('getDerivedDrift_cloudEmbeddings', () => DataProvider.countEmbeddings(userId)),
      orNull('getDerivedDrift_cloudStores', () => DataProvider.countLocalStoreRecords(userId, SUPPORTED_LOCAL_STORES)),
    ]);

    return {
      notes: local.notes,
      summaries: { ...local.summaries, cloud: cloudSummaries },
      embeddings: { ...local.embeddings, cloud: cloudEmbeddings },
      stores: { local: localStores, cloud: cloudStores },
    };
  },
};
