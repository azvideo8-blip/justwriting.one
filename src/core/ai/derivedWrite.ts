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

/** Записывает строку, если страж ещё в силе. `noteKey` — номер заметки строки
 *  (местный или uuid), `null` — строка ни к одной заметке не привязана.
 *  `false` — не записано: с начала работы данные стёрли. */
export async function putDerived<S extends StoreNames<JustWritingDB>>(
  db: DB,
  store: S,
  row: StoreValue<JustWritingDB, S>,
  guard: DerivedGuard,
  noteKey: string | null | undefined,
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
  // Тот же перенос облачной отметки, что у обёртки `db.put` (SF-5): строку собирают заново.
  if (CLOUD_STAMP_STORES.includes(store) && typeof os.keyPath === 'string') {
    const key = (row as Record<string, unknown>)[os.keyPath] as IDBValidKey | undefined;
    const prev = key === undefined ? undefined : await os.get(key as never);
    value = carryCloudSyncFields(row as Record<string, unknown>, prev as Record<string, unknown> | undefined);
  }
  await os.put(value as StoreValue<JustWritingDB, S>);
  await tx.done;
  return true;
}
