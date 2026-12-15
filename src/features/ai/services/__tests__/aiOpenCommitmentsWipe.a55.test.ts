// Аудит 15.12-2 (Qoder Н-2): план из снимка не пишется после «Удалить все данные ИИ».
// Мутация: писать `c` из снимка без перечитки и стража → красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const UID = 'MARKER_AUD_055_COMMIT_USER';
const MARK = 'MARKER_AUD_055_COMMIT';
const OLD = Date.now() - 40 * 24 * 60 * 60 * 1000;

const h = vi.hoisted(() => ({
  onVisible: undefined as undefined | (() => Promise<void>),
}));

vi.mock('@/core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() },
  cloudBaseOf: (x: unknown) => x,
}));
vi.mock('@/features/ai/utils/retrieval/docSnapshot', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/features/ai/utils/retrieval/docSnapshot')>();
  return {
    ...orig,
    loadVisibleNoteKeys: async () => {
      const visible = await orig.loadVisibleNoteKeys();
      await h.onVisible?.();
      return visible;
    },
  };
});

import * as authModule from '@/core/auth';
import { getLocalDb } from '@/core/storage/localDb';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';
import { AICommitmentService } from '@/features/ai/services/AICommitmentService';

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  h.onVisible = undefined;
  vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiCommitments', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 'Заметка', currentVersion: 1, tags: [] } as never);
  await db.put('aiSummaries', { documentId: 'n1', documentUuid: 'u1', summary: 's', processedAt: 1 } as never);
  await db.put('aiCommitments', { id: 'c1', text: MARK, documentId: 'n1', createdAt: OLD, date: '2026-11-01', status: 'open' } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('audit 0.11.55: getOpenCommitments writes stale status back from snapshot after wipe', () => {
  it('plan is not resurrected after «Удалить все данные ИИ»', async () => {
    h.onVisible = async () => { await wipeLocalAiData(UID); };
    await AICommitmentService.getOpenCommitments();
    const db = await getLocalDb(UID);
    const left = await db.count('aiCommitments');
    expect(left, 'plan returned after wipe').toBe(0);
  });

  it('young plan is not handed to the chat after «Удалить все данные ИИ»', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiCommitments', { id: 'c1', text: MARK, documentId: 'n1', createdAt: Date.now(), date: '2026-12-15', status: 'open' } as never);
    h.onVisible = async () => { await wipeLocalAiData(UID); };
    expect(await AICommitmentService.getOpenCommitments(), 'wiped plan reached the chat').toEqual([]);
  });

  it('plan deleted by hand while reading is not written back', async () => {
    h.onVisible = async () => { await (await getLocalDb(UID)).delete('aiCommitments', 'c1'); };
    await AICommitmentService.getOpenCommitments();
    expect(await (await getLocalDb(UID)).count('aiCommitments'), 'deleted plan came back').toBe(0);
  });
});
