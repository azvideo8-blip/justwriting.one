// Аудит 0.11.60 (Н-1, Qoder DeepSeek-Flash): пересказ граней держит замок граней на время
// вызовов модели (минуты), а уборка портрета шла ПОСЛЕ секции граней и ждала замок — всё
// это время ход чата брал старый портрет со скрытой заметкой. Теперь первая уборка
// (не повтор) убирает портрет до ожидания замка.
// Мутация: портрет снова после граней — красный.
import { it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u-a60' }) }));
vi.mock('../../data', () => ({ DataProvider: { updateProfile: vi.fn(async () => undefined) } }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { purgeNoteDerivatives } from '../noteDerivativePurge';
import { writeFacetStore } from '../facetLock';
import { getLocalDb } from '../../storage/localDb';

beforeEach(async () => {
  const db = await getLocalDb('u-a60');
  for (const s of ['documents', 'aiSummaries', 'aiTimeline', 'aiMonthlyDigest', 'aiPortrait', 'aiProfileFacets'] as const) await db.clear(s);
  await db.put('aiPortrait', { id: 'singleton', portrait: 'старый портрет', updatedAt: 1 } as never);
});

it('замок граней занят пересказом — портрет убран, не дожидаясь замка', async () => {
  let release!: () => void;
  const held = writeFacetStore(() => new Promise<void>(r => { release = r; }));
  const purge = purgeNoteDerivatives('doc_a60', 'u-a60', { assumeDerivatives: true });
  const db = await getLocalDb('u-a60');
  await vi.waitFor(async () => expect(await db.get('aiPortrait', 'singleton')).toBeUndefined(), { timeout: 500 });
  release();
  await held;
  const res = await purge;
  expect(res.portraitFailed).toBe(false);
});
