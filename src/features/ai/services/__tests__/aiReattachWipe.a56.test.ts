import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'MARKER_AUD_055_REATTACH_UID';
const TEXT = 'MARKER_AUD_055_REATTACH_TEXT';
const h = vi.hoisted(() => ({ hook: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_AUD_055_REATTACH_UID' }) }));
vi.mock('@/core/data', () => ({ DataProvider: new Proxy({} as Record<string, unknown>, { get: () => async () => undefined }) }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/features/ai/utils/embeddingIndexer', () => ({ sha256Hex: async (s: string) => s, isEmbeddingFresh: () => true }));

import { getLocalDb } from '@/core/storage/localDb';
import { LocalVersionService } from '@/core/services/LocalVersionService';
import { reattachOrphanedAnalysis } from '@/features/ai/services/AIRestoreService';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear(); h.hook = undefined;
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings', 'aiTimeline'] as const) await db.clear(s);
  await db.put('documents', { id: 'local_n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [], lastSessionAt: 1_700_000_000_000 } as never);
  await db.put('aiSummaries', { documentId: 'old_device_id', contentHash: TEXT, summary: 'синтетический разбор', processedAt: 5 } as never);
});

describe('aud 0.11.56: перевязка сирот после «Удалить все данные ИИ»', () => {
  it('контроль: без стирания сирота привязывается', async () => {
    vi.spyOn(LocalVersionService, 'getLatestContent').mockResolvedValue(TEXT);
    const res = await reattachOrphanedAnalysis();
    expect(res.summaries).toBe(1);
    expect(await (await getLocalDb(UID)).count('aiSummaries')).toBe(1);
  });

  it('стирание данных ИИ посреди перевязки — разбор не возвращается', async () => {
    vi.spyOn(LocalVersionService, 'getLatestContent').mockImplementation(async () => {
      const f = h.hook; h.hook = undefined; await f?.();
      return TEXT;
    });
    h.hook = () => wipeLocalAiData(UID);
    const res = await reattachOrphanedAnalysis();
    const db = await getLocalDb(UID);
    expect(res.summaries).toBe(0);
    expect(await db.count('aiSummaries'), 'стёртый разбор вернулся перевязкой').toBe(0);
  });
});
