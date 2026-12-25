import type { IDBPTransaction } from 'idb';
import { getLocalDb, type AIProfileFacet, type JustWritingDB } from '../storage/localDb';
import type { DerivedRunGuard } from '../ai/derivedGeneration';

type AppDb = Awaited<ReturnType<typeof getLocalDb>>;

// Сериализация записи в aiProfileFacets.
//
// Лок живёт отдельным модулем в core/services, чтобы его могли
// безопасно импортировать как core (LocalDocumentService), так и features/ai.
let facetWriteLock: Promise<unknown> = Promise.resolve();

export function withFacetLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = facetWriteLock.then(fn);
  facetWriteLock = result.then(() => undefined, () => undefined);
  return result;
}

export interface FacetStoreWriter {
  put(facet: AIProfileFacet): Promise<string>;
  clear(): Promise<void>;
  delete(id: string): Promise<void>;
  getAll(): Promise<AIProfileFacet[]>;
  get(id: string): Promise<AIProfileFacet | undefined>;
  transaction(mode?: 'readwrite'): IDBPTransaction<JustWritingDB, ['aiProfileFacets'], 'readwrite'>;
  readonly db: AppDb;
}

export async function writeFacetStore<T>(
  fn: (store: FacetStoreWriter, db: AppDb) => Promise<T>,
): Promise<T> {
  return withFacetLock(async () => {
    const db = await getLocalDb();
    const store: FacetStoreWriter = {
      put: (facet) => db.put('aiProfileFacets', facet),
      clear: () => db.clear('aiProfileFacets'),
      delete: (id) => db.delete('aiProfileFacets', id),
      getAll: () => db.getAll('aiProfileFacets'),
      get: (id) => db.get('aiProfileFacets', id),
      transaction: (mode = 'readwrite') => db.transaction('aiProfileFacets', mode),
      db,
    };
    return fn(store, db);
  });
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every(id => b.includes(id));

/** Аудит 0.11.60 (Н-2 Qoder): правка грани после вызова модели — по свежей строке в
 *  транзакции, а не из снимка начала прохода. Замок граней — только этой вкладки: уборка
 *  в соседней (скрытие, удаление) проходила, пока ждали модель, и снимок возвращал грань
 *  со скрытой заметкой. Не пишем, если с начала прохода (`run`) убирали её заметки, если
 *  строки уже нет или её заметки — не те, что в снимке. `false` — не записано. */
export async function putFacetFresh(
  db: AppDb,
  run: DerivedRunGuard,
  snap: Pick<AIProfileFacet, 'id' | 'noteIds'>,
  edit: (fresh: AIProfileFacet) => AIProfileFacet,
): Promise<boolean> {
  const tx = db.transaction('aiProfileFacets', 'readwrite');
  const fresh = await tx.store.get(snap.id);
  // Аудит 0.11.61 (Н-3 Qoder): и строка с лишними заметками — сборщик соседней вкладки
  // добавил заметку под тем же id; пересказ по снимку снял бы с неё «ждёт пересказа».
  if (!fresh || !run.current(snap.noteIds) || !sameIds(snap.noteIds, fresh.noteIds)) {
    await tx.done;
    return false;
  }
  await tx.store.put(edit(fresh));
  await tx.done;
  return true;
}
