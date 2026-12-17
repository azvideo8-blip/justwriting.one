import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 0.11.57: удаление заметки чистило «историю жизни» и убеждения из снимка —
// «Удалить все данные ИИ» посреди уборки возвращало стёртые строки.
const UID = 'MARKER_A57_CASCADE';
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_A57_CASCADE' }) }));
vi.mock('@/features/ai/services/LifeStoryService', () => ({ LifeStoryService: {} }));
const { getLocalDb } = await import('@/core/storage/localDb');
const { LocalDocumentService } = await import('@/core/services/LocalDocumentService');
const { wipeLocalAiData } = await import('@/features/auth/services/aiLocalWipe');

/** Стирание запускается сразу после чтения стора `store` уборкой. */
async function wipeAfterRead(store: string) {
  const db = await getLocalDb(UID);
  const orig = db.getAll;
  let wiped = false;
  (db as unknown as { getAll: typeof db.getAll }).getAll = (async (s: never, ...rest: never[]) => {
    const rows = await orig(s, ...rest);
    if ((s as string) === store && !wiped) { wiped = true; await wipeLocalAiData(UID); }
    return rows;
  }) as typeof db.getAll;
  try {
    await LocalDocumentService.cascadeDeleteAIDerivatives('n1', 'u1', UID, true);
  } finally {
    (db as unknown as { getAll: typeof db.getAll }).getAll = orig;
  }
  expect(wiped).toBe(true);
}

describe('a57: удаление заметки и «Удалить все данные ИИ» внахлёст', () => {
  beforeEach(async () => {
    localStorage.clear();
    const db = await getLocalDb(UID);
    for (const s of ['documents', 'lifeStory', 'aiBeliefs', 'aiSummaries', 'aiEmbeddings', 'aiTimeline', 'aiThemeLedger'] as const) await db.clear(s);
    await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
    await db.put('lifeStory', { eventDate: '2026-01-02', title: 'синтетика', sourceDocumentIds: ['n1', 'n2'] } as never);
    await db.put('aiBeliefs', { id: 'b1', belief: 'синтетика', clusterSize: 2, updatedAt: 1, evidence: [{ noteId: 'n1' }, { noteId: 'n2' }] } as never);
  });

  it('контроль: без стирания у строк остаётся второй источник', async () => {
    await LocalDocumentService.cascadeDeleteAIDerivatives('n1', 'u1', UID, true);
    const db = await getLocalDb(UID);
    expect((await db.get('lifeStory', '2026-01-02'))?.sourceDocumentIds).toEqual(['n2']);
    expect(((await db.get('aiBeliefs', 'b1')) as { evidence: unknown[] }).evidence).toEqual([{ noteId: 'n2' }]);
  });

  it('история жизни не возвращается', async () => {
    await wipeAfterRead('lifeStory');
    expect(await (await getLocalDb(UID)).count('lifeStory')).toBe(0);
  });

  it('убеждения не возвращаются', async () => {
    await wipeAfterRead('aiBeliefs');
    expect(await (await getLocalDb(UID)).count('aiBeliefs')).toBe(0);
  });
});
