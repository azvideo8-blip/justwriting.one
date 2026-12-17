// Аудит 0.11.58 (Н-A): две уборки внахлёст (авточистка корзины удаляет заметки
// параллельно) писали строку каждая из своего снимка — удалённая соседней заметка
// возвращалась в «историю жизни», убеждения и темы.
import { it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
const UID = 'MARKER_A58_TWO';
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_A58_TWO' }) }));
vi.mock('@/features/ai/services/LifeStoryService', () => ({ LifeStoryService: {} }));
const { getLocalDb } = await import('@/core/storage/localDb');
const { LocalDocumentService } = await import('@/core/services/LocalDocumentService');
beforeEach(async () => {
  localStorage.clear();
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'lifeStory', 'aiBeliefs', 'aiThemeLedger'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
  await db.put('documents', { id: 'n2', uuid: 'u2', title: 't', currentVersion: 1, tags: [] } as never);
  await db.put('lifeStory', { eventDate: '2026-01-02', title: 'синтетика', sourceDocumentIds: ['n1', 'n2'] } as never);
  await db.put('aiThemeLedger', { id: 't1', count: 2, evidence: [{ noteId: 'n1' }, { noteId: 'n2' }] } as never);
  await db.put('aiBeliefs', { id: 'b1', belief: 'синтетика', clusterSize: 2, updatedAt: 1, evidence: [{ noteId: 'n1' }, { noteId: 'n2' }] } as never);
});
it.each(['lifeStory', 'aiThemeLedger', 'aiBeliefs'])('две уборки внахлёст (%s): удалённая заметка не остаётся', async (store) => {
  const db = await getLocalDb(UID);
  const orig = db.getAll; let done = false;
  (db as unknown as { getAll: unknown }).getAll = (async (s: never, ...rest: never[]) => {
    const rows = await orig(s, ...rest);
    if ((s as string) === store && !done) { done = true; await LocalDocumentService.cascadeDeleteAIDerivatives('n2', 'u2', UID, true); }
    return rows;
  });
  try { await LocalDocumentService.cascadeDeleteAIDerivatives('n1', 'u1', UID, true); } finally { (db as unknown as { getAll: unknown }).getAll = orig; }
  expect(done).toBe(true);
  const ls = await db.get('lifeStory', '2026-01-02');
  const b = await db.get('aiBeliefs', 'b1') as { evidence?: unknown[] } | undefined;
  const t = await db.get('aiThemeLedger', 't1') as { evidence?: unknown[] } | undefined;
  const ids = (r?: { evidence?: unknown[] }) => ((r?.evidence ?? []) as { noteId: string }[]).map(e => e.noteId);
  expect([...(ls?.sourceDocumentIds ?? []), ...ids(b), ...ids(t)]).toEqual([]);
});

it('ревью 0.11.59: правка строки уходит в облако (история жизни, темы, убеждения)', async () => {
  const { LocalStoreSyncService } = await import('@/core/services/LocalStoreSyncService');
  const spy = vi.spyOn(LocalStoreSyncService, 'scheduleStoreSync').mockImplementation(() => {});
  await LocalDocumentService.cascadeDeleteAIDerivatives('n1', 'u1', UID, true);
  const synced = spy.mock.calls.map(c => `${String(c[0])}:${String(c[1])}`);
  expect(synced).toEqual(expect.arrayContaining(['lifeStory:2026-01-02', 'aiThemeLedger:t1', 'aiBeliefs:b1']));
  spy.mockRestore();
});
