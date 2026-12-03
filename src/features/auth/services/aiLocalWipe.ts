import { getLocalDb } from '../../../core/storage/localDb';
import { writeFacetStore } from '../../../core/services/facetLock';
import { clearAiDerivedLocalCaches } from './accountScopedKeys';

/**
 * «Удалить все данные ИИ» на этом устройстве: все ИИ-сторы IndexedDB (сводки, векторы,
 * портрет, грани, память, разговоры, хроника…), кэши производных в localStorage и
 * отметки «разобрана». Одна функция для устройства-инициатора и для устройства,
 * увидевшего отметку 0054: раньше второе стирало только сводки и векторы, а портрет и
 * память оставались и уходили модели (ревью 03.12, M2).
 */
export async function wipeLocalAiData(uid: string): Promise<void> {
  const db = await getLocalDb(uid);
  const aiStores = Array.from(db.objectStoreNames).filter(name => name.startsWith('ai') || name === 'lifeStory');
  for (const store of aiStores) {
    if (store === 'aiProfileFacets') await writeFacetStore(s => s.clear());
    else await db.clear(store);
  }
  // N-2: кэш портрета и тем в localStorage — иначе портрет возвращался.
  clearAiDerivedLocalCaches(uid);
  const tx = db.transaction('documents', 'readwrite');
  for (const doc of await tx.store.getAll()) {
    if (doc.aiProcessed) await tx.store.put({ ...doc, aiProcessed: false });
  }
  await tx.done;
}
