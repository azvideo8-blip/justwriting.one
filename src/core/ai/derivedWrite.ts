import type { IDBPDatabase, StoreNames, StoreValue } from 'idb';
import { CLOUD_STAMP_STORES, carryCloudSyncFields, type JustWritingDB } from '../storage/localDb';

/**
 * Аудит 16.12, третий круг «стёртое возвращается» (0.11.54 → 0.11.55 → 0.11.56).
 * Каждый круг находил писателя производного ИИ, который либо не сверялся со
 * стиранием, либо сверялся не по тому номеру заметки (облачный uuid вместо
 * местного `local_…`, который поднимает уборка). Чинили по писателю — следующий
 * круг находил соседа.
 *
 * Теперь запись производного в локальную базу — только здесь (ворота
 * `src/test/derivedWriteGate.test.ts` держат это храповиком):
 * - сверка со стражем и запись — в одной транзакции: стирание, начатое после
 *   сверки, встаёт за ней и уносит строку; начатое до — сверку не проходит;
 * - номер заметки разрешается в оба вида (местный и uuid) по строке `documents`,
 *   и страж проверяет оба — какой бы номер ни лежал в строке.
 */
export interface DerivedGuard {
  /** `false` — с начала работы было стирание всего или уборка одной из заметок. */
  current: (noteIds?: readonly string[]) => boolean;
}

type DB = IDBPDatabase<JustWritingDB>;

/** Аудит 16.12: та же версия строки — тот же разбор (время разбора и хэш текста). */
function sameVersion(a: unknown, b: unknown): boolean {
  if (!a || !b) return !a && !b;
  const x = a as { processedAt?: unknown; contentHash?: unknown };
  const y = b as { processedAt?: unknown; contentHash?: unknown };
  return x.processedAt === y.processedAt && x.contentHash === y.contentHash;
}

/** Записывает строку, если страж ещё в силе. `noteKey` — номер заметки строки
 *  (местный или uuid), `null` — строка ни к одной заметке не привязана.
 *  `false` — не записано: с начала работы данные стёрли.
 *  `over` — строка, от которой считали `row` до ожидания (`undefined` — строки не было).
 *  Если в базе к записи уже другая версия (новый разбор), запись не делается и
 *  ответ `false`: отметка «отправлено» или облачная копия не затирают свежий разбор. */
export async function putDerived<S extends StoreNames<JustWritingDB>>(
  db: DB,
  store: S,
  row: StoreValue<JustWritingDB, S>,
  guard: DerivedGuard,
  noteKey: string | null | undefined,
  opts?: { over: StoreValue<JustWritingDB, S> | undefined },
): Promise<boolean> {
  const tx = db.transaction([store, 'documents'], 'readwrite');
  const ids: string[] = [];
  if (noteKey) {
    const docs = tx.objectStore('documents');
    const doc = (await docs.get(noteKey)) ?? (await docs.index('by-uuid' as never).get(noteKey as never));
    for (const id of [noteKey, doc?.id, doc?.uuid]) if (id && !ids.includes(id)) ids.push(id);
  }
  if (!guard.current(ids)) {
    await tx.done;
    return false;
  }
  const os = tx.objectStore(store);
  let value: unknown = row;
  const stamped = CLOUD_STAMP_STORES.includes(store);
  if ((stamped || opts) && typeof os.keyPath === 'string') {
    const key = (row as Record<string, unknown>)[os.keyPath] as IDBValidKey | undefined;
    const prev = key === undefined ? undefined : await os.get(key as never);
    if (opts && !sameVersion(prev, opts.over)) {
      await tx.done;
      return false;
    }
    // Тот же перенос облачной отметки, что у обёртки `db.put` (SF-5): строку собирают заново.
    if (stamped) value = carryCloudSyncFields(row as Record<string, unknown>, prev as Record<string, unknown> | undefined);
  }
  await os.put(value as StoreValue<JustWritingDB, S>);
  await tx.done;
  return true;
}

/** Аудит 17.12: строка, которую собираются выгрузить, — всё ещё та версия, что
 *  лежит в базе. Иначе проход по снимку кладёт в облако старый разбор поверх
 *  нового, выгруженного его собственной записью.
 *  ponytail: проверка перед отправкой, не атомарна с сетью — окно в один запрос;
 *  новая версия выгружает себя сама после своей записи. */
export async function isLatestVersion(
  db: DB,
  store: 'aiSummaries' | 'aiEmbeddings',
  row: { documentId: string; processedAt?: unknown; contentHash?: unknown },
): Promise<boolean> {
  // Аудит 0.11.58 (Н-F): строки нет — отказ. Выгружают только то, что лежит в базе
  // (запись только что сделана или взята из неё); пропавшая строка — удалённая заметка.
  // Страж поколения этого не ловит: уборка поднимает поколение до удаления строк.
  const local = await db.get(store, row.documentId);
  return !!local && sameVersion(local, row);
}

/** Аудит 0.11.58 (Н-A): правка строки по ключу — перечитка, правка и запись в одной
 *  транзакции со стражем. Снимок (`getAll`) годится только найти ключи: две уборки
 *  внахлёст, писавшие строку из своего снимка, возвращали заметку, убранную соседней.
 *  `edit` получает свежую строку: `undefined` — не трогать, `null` — удалить.
 *  Ответ: `'put' | 'deleted'`, `null` — строки нет или правка не нужна, `false` — страж. */
export async function updateDerived<S extends StoreNames<JustWritingDB>>(
  db: DB,
  store: S,
  key: IDBValidKey,
  edit: (row: StoreValue<JustWritingDB, S>) => StoreValue<JustWritingDB, S> | null | undefined,
  guard: DerivedGuard,
): Promise<'put' | 'deleted' | null | false> {
  const tx = db.transaction([store, 'documents'], 'readwrite');
  if (!guard.current([])) {
    await tx.done;
    return false;
  }
  const os = tx.objectStore(store);
  const prev = await os.get(key as never);
  const next = prev === undefined ? undefined : edit(prev);
  let result: 'put' | 'deleted' | null = null;
  if (next === null) {
    await os.delete(key as never);
    result = 'deleted';
  } else if (next !== undefined) {
    const value = CLOUD_STAMP_STORES.includes(store)
      ? carryCloudSyncFields(next as Record<string, unknown>, prev as Record<string, unknown>)
      : next;
    await os.put(value as StoreValue<JustWritingDB, S>);
    result = 'put';
  }
  await tx.done;
  return result;
}
