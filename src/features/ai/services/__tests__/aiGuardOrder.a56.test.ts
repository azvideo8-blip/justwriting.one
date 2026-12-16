import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 15.12-2 (подозрения Qoder), правки 0.11.56 без своего теста до 16.12:
// уборка или стирание, пришедшие ровно во время чтения, не дают записи вернуться.

const UID = 'MARKER_A56_ORDER_USER';

vi.mock('@/features/ai/services/AIService', () => ({ AIService: { embed: vi.fn(), extractChatMemory: vi.fn() } }));
vi.mock('@/core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() },
  cloudBaseOf: (x: unknown) => x,
}));

import * as authModule from '@/core/auth';
import { getLocalDb } from '@/core/storage/localDb';
import { bumpDerivedGeneration, derivedWriteGuard } from '@/core/ai/derivedGeneration';
import { AICommitmentService } from '@/features/ai/services/AICommitmentService';
import { resolveCanonicalId } from '@/features/ai/services/AIEmbeddingService';

/** При `nth`-м запросе `get` к стору `store` выполнить `fn` (уборка «во время чтения»). */
function onGet(store: string, nth: number, fn: () => void): void {
  const orig = IDBObjectStore.prototype.get;
  let seen = 0;
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (this.name === store && ++seen === nth) fn();
    return orig.apply(this, args as [IDBValidKey | IDBKeyRange]);
  });
}

beforeEach(async () => {
  localStorage.clear();
  vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiCommitments', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('a56: страж после чтения', () => {
  // Мутация: вернуть `guard.current()` до `await db.get('documents', …)` в stillVisible → красный.
  it('план: уборка заметки во время последнего чтения заметки — план не пишется', async () => {
    const guard = derivedWriteGuard(UID, ['n1']);
    // Без согласия на векторы заметка читается дважды; второе чтение — прямо перед записью.
    onGet('documents', 2, () => bumpDerivedGeneration(UID, 'n1'));
    await AICommitmentService.upsertCommitments('n1', ['Позвонить MARKER_A56'], '2026-12-16', guard);
    expect(await (await getLocalDb(UID)).count('aiCommitments')).toBe(0);
  });

  it('контроль: без уборки план пишется', async () => {
    await AICommitmentService.upsertCommitments('n1', ['Позвонить MARKER_A56'], '2026-12-16', derivedWriteGuard(UID, ['n1']));
    expect(await (await getLocalDb(UID)).count('aiCommitments')).toBe(1);
  });

  // Мутация: чтение и запись в разных транзакциях (`db.get` + `db.put`) → красный.
  it('вектор: стирание стора во время чтения — номер не возвращает строку', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiEmbeddings', { documentId: 'n1', vectors: [[0.1]], model: 'm', dim: 1, processedAt: 1 } as never);
    let wipe: Promise<void> | undefined;
    onGet('aiEmbeddings', 1, () => { wipe = getLocalDb(UID).then(d => d.clear('aiEmbeddings')); });
    expect(await resolveCanonicalId({ documentId: 'n1' })).toBe('u1');
    await wipe;
    expect(await db.count('aiEmbeddings'), 'стёртый вектор вернулся').toBe(0);
  });
});
