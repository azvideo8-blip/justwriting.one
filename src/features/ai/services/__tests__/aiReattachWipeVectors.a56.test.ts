import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'MARKER_AUD56_REATTACH';
const h = vi.hoisted(() => ({ onInvalidate: undefined as undefined | (() => void) }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_AUD56_REATTACH' }) }));
vi.mock('@/core/services/embeddingIndexCache', () => ({
  invalidateEmbeddingIndexCache: () => { const f = h.onInvalidate; h.onInvalidate = undefined; f?.(); },
  readEmbeddingIndex: async () => [],
  getCachedEmbedding: () => null,
}));

import { getLocalDb } from '@/core/storage/localDb';
import { reattachOrphanedAnalysis } from '@/features/ai/services/AIRestoreService';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';

beforeEach(async () => {
  localStorage.clear(); h.onInvalidate = undefined;
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings', 'aiTimeline'] as const) await db.clear(s);
  for (let i = 0; i < 5; i++) {
    await db.put('documents', { id: `n${i}`, uuid: `u${i}`, title: 't', currentVersion: 1, tags: [], lastSessionAt: Date.parse('2026-12-01T12:00:00') } as never);
    await db.put('aiSummaries', { documentId: `old${i}`, documentUuid: `u${i}`, summary: 'синтетика', processedAt: 1 } as never);
    await db.put('aiEmbeddings', { documentId: `old${i}`, documentUuid: `u${i}`, vectors: [[0.1]], model: 'm', dim: 1, processedAt: 1 } as never);
  }
});

describe('aud 16.12: переподвязка сирот против «Удалить все данные ИИ»', () => {
  it('стирание посреди прохода: разборы и векторы не возвращаются', async () => {
    let wipe: Promise<void> | undefined;
    h.onInvalidate = () => { wipe = wipeLocalAiData(UID); };
    await reattachOrphanedAnalysis();
    await wipe;
    const db = await getLocalDb(UID);
    const left = (await db.count('aiSummaries')) + (await db.count('aiEmbeddings'));
    expect(left, 'стёртое вернулось переподвязкой').toBe(0);
  });
});
