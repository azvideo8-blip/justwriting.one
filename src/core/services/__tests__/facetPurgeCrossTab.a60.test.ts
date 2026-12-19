// Аудит 0.11.60 (класс Н-2): уборка заметки читала грани ДО своей транзакции записи, а
// замок граней — только этой вкладки. Уборка другой заметки в соседней вкладке между
// чтением и записью терялась: снимок возвращал грани её заметку. Теперь чтение и запись —
// одной транзакцией. Мутация: снова `store.getAll()` до `store.transaction()` — красный.
import { it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u-a60x' }) }));
vi.mock('../../data', () => ({ DataProvider: { updateProfile: vi.fn(async () => undefined) } }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { purgeNoteDerivatives } from '../noteDerivativePurge';
import { writeFacetStore } from '../facetLock';
import { getLocalDb } from '../../storage/localDb';

const facet = { id: 'f1', label: 'тема', summary: 'с', centroid: [], noteIds: ['n1', 'n2', 'n3'], noteCount: 3, chunkCount: 3, firstAt: 0, lastAt: 0, updatedAt: 1 };

it('уборка в соседней вкладке между чтением и записью граней не теряется', async () => {
  const db = await getLocalDb('u-a60x');
  await writeFacetStore(s => s.put(facet as never));

  // Соседняя вкладка: своя уборка n2 — своей транзакцией, мимо замка этой вкладки.
  // Запускается в момент, когда эта вкладка читает грани.
  let neighbour: Promise<void> | undefined;
  const orig = IDBObjectStore.prototype.getAll;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === 'aiProfileFacets' && !neighbour) {
      neighbour = (async () => {
        const tx = db.transaction('aiProfileFacets', 'readwrite');
        const row = await tx.store.get('f1');
        if (row) await tx.store.put({ ...row, noteIds: row.noteIds.filter(id => id !== 'n2') });
        await tx.done;
      })();
    }
    return orig.apply(this, args as never);
  });
  try {
    await purgeNoteDerivatives('n1', 'u-a60x', { only: { facets: true } });
    await neighbour;
  } finally {
    spy.mockRestore();
  }
  expect(neighbour).toBeDefined();
  expect((await db.get('aiProfileFacets', 'f1'))?.noteIds).toEqual(['n3']);
});
