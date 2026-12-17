import { getLocalDb } from '../../../core/storage/localDb';
import type { AIDocumentEmbedding } from '../../../core/storage/localDb';
import { getCurrentUser } from '../../../core/auth';
import { DataProvider } from '../../../core/data';
import { maybeEncrypt, maybeDecrypt } from '../../../core/crypto/cryptoHelpers';
import { reportError } from '../../../shared/errors/reportError';
import { cloudSyncEnabled } from '../../../core/sync/cloudSyncEnabled';
import { canonicalDocumentId } from '../utils/canonicalDocumentId';
import { isExcludedFromAI } from '../utils/isExcludedFromAI';
import { canUploadDerivatives, LOCAL_ONLY_DOCUMENT } from './derivativeUpload';
import { derivedWriteGuard, type DerivedWriteGuard } from '../../../core/ai/derivedGeneration';
import { isLatestVersion, putDerived, type DerivedGuard } from '../../../core/ai/derivedWrite';
import { readEmbeddingIndex, getCachedEmbedding, invalidateEmbeddingIndexCache } from '../../../core/services/embeddingIndexCache';


// Gentle pacing between consecutive cloud writes in a bulk sync loop —
// this is a DAILY total quota, so pacing alone can't prevent exhausting it,
// but it avoids an instant burst of hundreds of writes in the same tick.
const SYNC_PACE_MS = 200;
function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

// Encrypt fields on save: only the chunked vectorsJson.
const ENCRYPT_FIELDS = ['vectorsJson', 'chunkTextsJson', 'model', 'contentHash'];
const DECRYPT_FIELDS = ['vectorsJson', 'chunkTextsJson', 'model', 'contentHash'];
const ARRAY_FIELDS: string[] = [];

const MAX_CLOUD_EMBEDDING_BYTES = 1_000_000;

// Реестр свежести выгрузки (AUD-8). Запись эмбеддинга тянет сотни КБ векторов,
// поэтому «есть ли отстающие» нельзя выяснять полным чтением стора на каждый
// фоновый проход. Здесь держится только признак: documentId → 1, если запись
// уже синхронизирована или помечена как превышающая лимит. Обновляется во всех
// местах, где пишутся cloudSyncedAt/cloudSkipped; при отсутствии записи в
// реестре считается, что она не синхронизирована (безопасно: лишняя выгрузка
// вместо потери).
const CLOUD_FRESH_LS_KEY = 'ai_embedding_cloud_fresh_v1';

function loadFreshLedger(): Record<string, number> {
  try {
    const raw = localStorage.getItem(CLOUD_FRESH_LS_KEY);
    if (raw) return JSON.parse(raw) as Record<string, number>;
  } catch { /* ignore */ }
  return {};
}

function saveFreshLedger(ledger: Record<string, number>): void {
  try { localStorage.setItem(CLOUD_FRESH_LS_KEY, JSON.stringify(ledger)); } catch { /* намеренно: без отметки облако просто проверится ещё раз */ }
}

/** Помечает запись выгруженной (или пропущенной по размеру) в реестре. */
export function markCloudFresh(documentId: string): void {
  const ledger = loadFreshLedger();
  if (!ledger[documentId]) {
    ledger[documentId] = Date.now();
    saveFreshLedger(ledger);
  }
}

/** Снимает пометку: запись изменилась и снова подлежит выгрузке. */
export function markCloudStale(documentId: string): void {
  const ledger = loadFreshLedger();
  if (ledger[documentId] !== undefined) {
    delete ledger[documentId];
    saveFreshLedger(ledger);
  }
}


export function isOversizedError(msg: string): boolean {
  return /exceeds the maximum allowed size|exceeds.*1,?048,?576|invalid-argument.*size|document.*too large/i.test(msg);
}

/** RLS insert policy on ai_embeddings requires the parent document to already
 *  exist in the cloud. A local `documentUuid` doesn't guarantee that — it's
 *  set the moment the note is created locally, long before (or instead of)
 *  the document itself reaching the server. Same "not ready yet" case as the
 *  missing-uuid branch above, just caught after the request instead of
 *  before it. */
function isRlsDocumentNotReadyError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  const msg = e instanceof Error ? e.message : String(e);
  return code === '42501' || /row-level security policy/i.test(msg);
}

/**
 * The storage quota is measured in write UNITS, which scale with
 * document size — not in documents. At 4096 dimensions a full-precision float
 * serialises as ~20 characters ("-0.019052172876211"), so a multi-chunk note
 * produces a 400-900 KB document and roughly fifty of them exhaust the whole
 * day. Six decimals is far beyond what cosine similarity can distinguish on a
 * normalised vector and roughly halves the payload.
 */
function roundVectors(vectors: number[][]): number[][] {
  return vectors.map(chunk => chunk.map(v => Math.round(v * 1e6) / 1e6));
}

export async function saveEmbeddingToCloud(userId: string, emb: AIDocumentEmbedding, guard?: DerivedWriteGuard): Promise<{ skipped: boolean }> {
  // Заметка снята с облака — вектор остаётся на устройстве. Отказ отдельной
  // меткой: вызывающие не пишут его в журнал и не держат запись в очереди.
  const db = await getLocalDb(userId);
  const doc = await db.get('documents', emb.documentId);
  // Дейлик 29.11 (Н-3): вектор (с кусками текста) скрытой от ИИ заметки — тоже нет.
  if (!canUploadDerivatives(doc) || (doc && isExcludedFromAI(doc))) throw new Error(`${LOCAL_ONLY_DOCUMENT}:${emb.documentId}`);
  const canonicalId = await resolveCanonicalId(emb);
  if (!canonicalId) {
    // За вектором не стоит заметки: под локальным номером база строку не
    // примет, и отправлять её бессмысленно. Отказ громкий, чтобы проход
    // выгрузки не отчитался успехом за строку, которой в облаке не появилось.
    throw new Error(`NO_CANONICAL_ID:${emb.documentId}`);
  }

  let payload: Record<string, unknown> = {
    documentId: emb.documentId,
    documentUuid: canonicalId,
    vectorsJson: JSON.stringify(roundVectors(emb.vectors)),
    chunkTextsJson: JSON.stringify(emb.chunkTexts ?? []),
    model: emb.model,
    dim: emb.dim,
    contentHash: emb.contentHash,
    processedAt: emb.processedAt,
    schemaV: emb.schemaV ?? null,
  };
  let encrypted = await maybeEncrypt(payload, ENCRYPT_FIELDS, ARRAY_FIELDS, userId);
  let size = new TextEncoder().encode(JSON.stringify(encrypted)).length;

  if (size > MAX_CLOUD_EMBEDDING_BYTES && emb.chunkTexts && emb.chunkTexts.length > 0) {
    payload = {
      ...payload,
      chunkTextsJson: JSON.stringify([]),
    };
    encrypted = await maybeEncrypt(payload, ENCRYPT_FIELDS, ARRAY_FIELDS, userId);
    size = new TextEncoder().encode(JSON.stringify(encrypted)).length;
  }

  if (size > MAX_CLOUD_EMBEDDING_BYTES) {
    return { skipped: true };
  }

  // Аудит 13.12 (Н-1): уборка прошла, пока шифровали, — в облако не пишем.
  if (guard?.current && !guard.current()) return { skipped: true };
  if (!(await isLatestVersion(db, 'aiEmbeddings', emb))) return { skipped: true };
  await DataProvider.saveEmbedding(userId, canonicalId, encrypted);
  return { skipped: false };
}

/**
 * Канонический номер заметки для строки в облаке.
 *
 * Политика RLS требует
 *   exists (select 1 from documents d where d.uuid = document_id and ...)
 * поэтому `local_…` её не проходит: Postgres отвечает 403 «new row violates
 * row-level security policy».
 *
 * Резолвинг живёт ЗДЕСЬ, в единственной точке выгрузки, а не у вызывающих.
 * В 0.8.22 он был расставлен по вызывающим — и `save`, и `syncPendingToCloud`
 * подставляли uuid сами, — а третий путь, `AIDerivedDataSyncService`,
 * читает строки из хранилища как есть и про эту договорённость не знал: 114
 * векторов отбились по политике на первом же ручном проходе выгрузки.
 * Одно правило — одна реализация, в той функции, через которую идут все.
 */
export async function resolveCanonicalId(emb: { documentId: string; documentUuid?: string | undefined }): Promise<string | null> {
  if (emb.documentUuid) return canonicalDocumentId(emb, undefined);
  const db = await getLocalDb();
  const doc = await db.get('documents', emb.documentId);
  const canonicalId = canonicalDocumentId(emb, doc);
  if (!canonicalId) return null;
  // Найденное запоминается: следующий проход не ищет заново.
  try {
    // Одна транзакция: стирание между чтением и записью не возвращает вектор (аудит 15.12-2).
    const tx = db.transaction('aiEmbeddings', 'readwrite');
    const existing = await tx.store.get(emb.documentId);
    if (existing) await tx.store.put({ ...existing, documentUuid: canonicalId });
    await tx.done;
    if (existing) invalidateEmbeddingIndexCache();
  } catch { /* ignore */ }
  return canonicalId;
}

function parseVectors(decrypted: Record<string, unknown>): number[][] {
  // New chunked format.
  if (typeof decrypted.vectorsJson === 'string') {
    try {
      const v = JSON.parse(decrypted.vectorsJson);
      if (Array.isArray(v) && Array.isArray(v[0])) return v as number[][];
      if (Array.isArray(v)) return [v as number[]];
    } catch { /* fall through */ }
  }
  return [];
}

/**
 * Decodes one cloud embedding payload. Exported so the bulk restore decodes
 * with exactly this logic rather than growing a second parser that drifts from it.
 */
export async function decodeCloudEmbedding(
  data: Record<string, unknown>,
  documentId: string,
): Promise<AIDocumentEmbedding> {
  const decrypted = await maybeDecrypt(data, DECRYPT_FIELDS, ARRAY_FIELDS);
  const docId = typeof decrypted.documentId === 'string' ? decrypted.documentId : documentId;
  const vectors = parseVectors(decrypted);
  const model = typeof decrypted.model === 'string' ? decrypted.model : '';
  const dim = typeof decrypted.dim === 'number' ? decrypted.dim : (vectors[0]?.length ?? 0);
  const contentHash = typeof decrypted.contentHash === 'string' ? decrypted.contentHash : '';
  const processedAt = typeof decrypted.processedAt === 'number' ? decrypted.processedAt : 0;
  const base: AIDocumentEmbedding = { documentId: docId, vectors, model, dim, contentHash, processedAt };
  // Замыкает круг: восстановленный эмбеддинг знает каноничный id своей заметки.
  if (typeof decrypted.documentUuid === 'string') base.documentUuid = decrypted.documentUuid;
  if (typeof decrypted.schemaV === 'number') base.schemaV = decrypted.schemaV;
  if (typeof decrypted.chunkTextsJson === 'string') {
    try {
      const ct = JSON.parse(decrypted.chunkTextsJson);
      if (Array.isArray(ct) && ct.length) base.chunkTexts = ct.map(String);
    } catch { /* ignore */ }
  }
  return base;
}

async function fetchEmbeddingFromCloud(userId: string, documentId: string): Promise<AIDocumentEmbedding | undefined> {
  const data = await DataProvider.getEmbedding(userId, documentId);
  if (!data) return undefined;
  return decodeCloudEmbedding(data as Record<string, unknown>, documentId);
}

export const AIEmbeddingService = {
  async get(documentId: string): Promise<AIDocumentEmbedding | undefined> {
    const db = await getLocalDb();
    // X-5: пока индекс тёплый, локальное точечное чтение не идёт в IndexedDB —
    // запись уже в памяти. Промах по кэшу уходит в облачную ветку, как раньше.
    const cached = getCachedEmbedding(documentId);
    if (cached) return cached;
    if (cached === null) {
      const local = await db.get('aiEmbeddings', documentId);
      if (local) return local;
    }

    const uid = getCurrentUser()?.uid;
    if (uid) {
      // Аудит 16.12: ответ облака, пришедший после стирания, не ложится обратно.
      const guard = derivedWriteGuard(uid, [documentId]);
      // Cloud is best-effort: a read can throw on permissions, offline, or a
      // LOCKED decrypt (E2E session key absent). Never let that break callers —
      // fall back to "not found" and rely on the local store / re-indexing.
      try {
        const cloud = await fetchEmbeddingFromCloud(uid, documentId);
        if (cloud) {
          // Пока шёл запрос, мог появиться свой разбор — облачная копия его не затирает.
          if (!(await putDerived(db, 'aiEmbeddings', cloud, guard, cloud.documentId, { over: undefined }))) {
            return guard.current() ? db.get('aiEmbeddings', cloud.documentId) : undefined;
          }
          invalidateEmbeddingIndexCache();
          return cloud;
        }
      } catch (e) {
        reportError(e, { action: 'ai_embedding_cloud_read' });
      }
    }
    return undefined;
  },

  async save(emb: AIDocumentEmbedding, guard?: DerivedWriteGuard): Promise<void> {
    const g: DerivedGuard = guard?.current ? { current: guard.current } : derivedWriteGuard(getCurrentUser()?.uid, [emb.documentId]);
    const stale = () => !g.current();
    const db = await getLocalDb();
    // Ревью AP2: проверка видимости и запись — одной транзакцией. Заметку,
    // скрытую, пока шёл вызов провайдера, clear() уже вычистил; без этого
    // вектор и чанки её текста ложились бы после него и уходили в облако.
    const tx = db.transaction(['documents', 'aiEmbeddings'], 'readwrite');
    const doc = await tx.objectStore('documents').get(emb.documentId);
    if (isExcludedFromAI(doc) || !g.current([emb.documentId, ...(doc?.uuid ? [doc.uuid] : [])])) { await tx.done; return; }
    // Populate documentUuid from the document for future reattach by uuid.
    const withUuid = doc?.uuid ? { ...emb, documentUuid: doc.uuid } : emb;
    await tx.objectStore('aiEmbeddings').put(withUuid);
    await tx.done;
    // Запись обновилась — старая пометка выгрузки больше не действует.
    markCloudStale(emb.documentId);
    invalidateEmbeddingIndexCache();

    if (isExcludedFromAI(await db.get('documents', emb.documentId))) return;
    const uid = getCurrentUser()?.uid;
    // SEC-8: Background write-time upload respects cloudSyncEnabled switch
    if (uid && cloudSyncEnabled(uid)) {
      try {
        // withUuid везде, а не emb: иначе запись обратно затирает documentUuid,
        // проставленный строкой выше, и привязка по каноничному id теряется
        // ровно тогда, когда выгрузка удалась.
        const { skipped } = await saveEmbeddingToCloud(uid, withUuid, g);
        if (stale()) return;
        if (!(await putDerived(db, 'aiEmbeddings', skipped ? { ...withUuid, cloudSkipped: true } : { ...withUuid, cloudSyncedAt: Date.now() }, g, withUuid.documentId, { over: withUuid }))) return;
        markCloudFresh(withUuid.documentId);
      } catch (e) {
        if (stale()) return;
        const msg = e instanceof Error ? e.message : String(e);
        if (isOversizedError(msg)) {
          if (!(await putDerived(db, 'aiEmbeddings', { ...withUuid, cloudSkipped: true }, g, withUuid.documentId, { over: withUuid }))) return;
          markCloudFresh(withUuid.documentId);
        } else if (isRlsDocumentNotReadyError(e)) {
          // Документ ещё не долетел до облака — запись остаётся pending без
          // отметки и без лога, syncPendingToCloud подхватит её позже.
        } else if (msg.startsWith(LOCAL_ONLY_DOCUMENT)) {
          // Заметка снята с облака: без отметки и без лога. Из очереди её
          // убирает сам syncPendingToCloud, пока признак стоит.
        } else if (!msg.includes('ENCRYPT_REQUIRED')) {
          reportError(e, { action: 'ai_embedding_cloud_save' });
        }
      }
    }
  },

  /** Uploads local embeddings not yet in the cloud (e.g. saved while E2E was
   *  locked, or left behind after an embedding-model change marked everything
   *  stale). Makes NO AI calls; uploads are paced sequentially with SYNC_PACE_MS.
   *  Stops early if E2E is locked; the rest retry on a later pass. */
  // failed — отказ выгрузки (в журнале); waiting — ждут, пока сама заметка дойдёт до
  // облака. Без них «всё уже синхронизировано» при оставшихся (диагностика).
  // unknown — отметка 0054 не сверилась, проход не начат: это не «всё выгружено» (ревью 03.12, L3).
  async syncPendingToCloud(): Promise<{ synced: number; pending: number; locked: boolean; failed: number; waiting: number; unknown?: true }> {
    const uid = getCurrentUser()?.uid;
    // 0054: до сверки отметки «данные ИИ стёрты» ничего не выгружаем — иначе векторы,
    // стёртые на другом устройстве, вернулись бы в облако. Сверка стирает их здесь же,
    // поэтому список отставших берётся после неё. Нет ответа — проход позже.
    if (uid) {
      const { applyAiWipeMark } = await import('./aiWipeMark');
      if (!(await applyAiWipeMark(uid))) return { synced: 0, pending: 0, locked: false, failed: 0, waiting: 0, unknown: true };
    }
    const db = await getLocalDb();
    // Полный getAll здесь десериализовал векторы и чанк-тексты ВСЕХ заметок
    // на каждый фоновый проход ради пары отставших. Свежесть берём из
    // реестра (AUD-8), целиком читаем только отстающие записи.
    const ledger = loadFreshLedger();
    const keys = await db.getAllKeys('aiEmbeddings');
    const pending: AIDocumentEmbedding[] = [];
    for (const key of keys) {
      if (ledger[String(key)]) continue;
      // Заметка снята с облака — вектор не отставший, а местный. Не помечаем:
      // вернётся заметка в облако — признак снимется, и запись снова в очереди.
      if (!canUploadDerivatives(await db.get('documents', String(key)))) continue;
      const meta = await db.get('aiEmbeddings', key);
      if (meta && !meta.cloudSyncedAt && !meta.cloudSkipped) {
        pending.push(meta);
      }
    }
    if (!uid || pending.length === 0) return { synced: 0, pending: pending.length, locked: false, failed: 0, waiting: uid ? 0 : pending.length };


    let synced = 0;
    let failed = 0;
    let waiting = 0;
    for (let i = 0; i < pending.length; i++) {
      const emb = pending[i]!;
      // DA-6 (проход 27.11): список снят в начале прохода; заметку могли скрыть от ИИ
      // или выбросить, пока выгружались предыдущие. Перечитка прямо перед выгрузкой;
      // не прочиталась — не выгружаем («нет ответа» ≠ «можно»).
      // Ревью 03.12 (M1): и сам вектор — его могла стереть сверка отметки 0054.
      // Аудит 15.12: и посреди выгрузки — отметка поколения до первого ожидания,
      // сверка перед каждой записью (второй вход — AIDerivedDataSyncService).
      const guard = derivedWriteGuard(uid, [emb.documentId]);
      try {
        if (isExcludedFromAI(await db.get('documents', emb.documentId))) continue;
        if ((await db.getKey('aiEmbeddings', emb.documentId)) === undefined) continue;
      } catch (e) {
        reportError(e, { action: 'embeddingSync_visibilityRead', documentId: emb.documentId });
        continue;
      }

      // save() подставляет documentUuid при записи, а этот путь — повторная
      // выгрузка отставших — раньше брал запись из хранилища как есть. У записей,
      // сохранённых до появления этого поля, uuid нет, выгрузка отлетает по RLS,
      // запись остаётся pending и повторяется КАЖДЫЙ фоновый проход. Отсюда и
      // поток одинаковых ошибок в журнале.
      let ready = emb;
      if (!ready.documentUuid) {
        const doc = await db.get('documents', emb.documentId);
        if (doc?.uuid) {
          ready = { ...emb, documentUuid: doc.uuid };
          // Сохраняем, чтобы не разрешать заново на каждом проходе.
          if (!(await putDerived(db, 'aiEmbeddings', ready, guard, ready.documentId, { over: emb }))) continue;
        } else {
          // Документа с каноническим id пока нет — выгружать нечего: RLS всё
          // равно откажет. Пропускаем ПОПЫТКУ, но запись НЕ помечаем.
          //
          // Помечать нельзя: при восстановлении из облака данные ИИ могут
          // приехать раньше самих заметок, и запись, похороненная как
          // «пропущенная», не выгрузилась бы уже никогда. Так она просто ждёт
          // документа — без запроса в сеть и без строки в журнале, то есть без
          // того спама, ради которого всё и чинится.
          waiting++;
          continue;
        }
      }

      try {
        const { skipped } = await saveEmbeddingToCloud(uid, ready, guard);
        // стёрто в пути — вектор не возвращаем
        if (!(await putDerived(db, 'aiEmbeddings', skipped ? { ...ready, cloudSkipped: true } : { ...ready, cloudSyncedAt: Date.now() }, guard, ready.documentId, { over: ready }))) continue;
        markCloudFresh(ready.documentId);
        if (!skipped) synced++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (isOversizedError(msg)) {
          if (!(await putDerived(db, 'aiEmbeddings', { ...ready, cloudSkipped: true }, guard, ready.documentId, { over: ready }))) continue;
          markCloudFresh(emb.documentId);
        } else if (msg.includes('ENCRYPT_REQUIRED')) {
          return { synced, pending: pending.length, locked: true, failed, waiting };
        } else if (isRlsDocumentNotReadyError(e)) {
          // Тот же случай, что и пропуск выше по отсутствию documentUuid —
          // просто пойман после запроса, а не до: сервер ещё не видит
          // документ. Не логируем и не помечаем — само перестанет повторяться,
          // как только сам документ долетит до облака.
          waiting++;
          continue;
        } else {
          failed++;
          reportError(e, { action: 'ai_embedding_cloud_sync', docId: emb.documentId });
        }
      }
      if (i < pending.length - 1) await sleep(SYNC_PACE_MS);
    }
    return { synced, pending: pending.length, locked: false, failed, waiting };
  },

  async getAll(): Promise<AIDocumentEmbedding[]> {
    // X-5: индекс в памяти, сверенный с набором ключей стора.
    return readEmbeddingIndex();
  },

  async hasAll(): Promise<Record<string, boolean>> {
    const db = await getLocalDb();
    const all = await db.getAll('aiEmbeddings');
    const map: Record<string, boolean> = {};
    for (const e of all) {
      map[e.documentId] = true;
    }
    return map;
  },

  async delete(documentId: string): Promise<void> {
    const db = await getLocalDb();
    await db.delete('aiEmbeddings', documentId);
    markCloudStale(documentId);
    invalidateEmbeddingIndexCache();
  },
};
