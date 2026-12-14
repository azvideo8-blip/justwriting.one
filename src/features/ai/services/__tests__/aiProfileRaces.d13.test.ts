// Аудит 13.12 (правило 5, Н-4/Н-5): портрет и месячная сводка, досчитанные после очистки
// источника, не возвращаются локально и не отменяют удаление в облаке. Тест аудитора, перенесён.
// Мутации: убрать проверку эпохи портрета перед put в savePortrait / guard в
// AIMonthlyDigestService → красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'MARKER_DAILY_2026_12_13_USER';
const NOTE = 'MARKER_DAILY_2026_12_13_NOTE';
const OTHER = 'MARKER_DAILY_2026_12_13_OTHER';
const MARK = 'MARKER_DAILY_2026_12_13_TEXT'.repeat(3);
const MONTH = '2026-11';
const cloud = vi.hoisted(() => ({ updates: [] as Array<{ table: string; payload: Record<string, unknown> }> }));

vi.mock('@/core/supabase/client', () => ({
  getSupabase: () => ({
    from(table: string) {
      let op = 'select';
      let payload: Record<string, unknown> | undefined;
      const q = {
        update(value: Record<string, unknown>) { op = 'update'; payload = value; return q; },
        eq() { return q; },
        then(resolve: (value: unknown) => void) {
          if (op === 'update') cloud.updates.push({ table, payload: payload! });
          resolve({ data: [], error: null });
        },
      };
      return q;
    },
  }),
}));

import * as authModule from '@/core/auth';
import { getLocalDb } from '@/core/storage/localDb';
import { setEncryptionEnabled, setProfileLoaded } from '@/core/crypto/cryptoHelpers';
import { setCloudSyncEnabled } from '@/core/sync/cloudSyncEnabled';
import { purgeNoteDerivatives } from '@/core/services/noteDerivativePurge';
import { readPersistedDeletes } from '@/core/services/LocalStoreSyncService';
import { AIProfileService } from '@/features/ai/services/AIProfileService';
import { AIMonthlyDigestService } from '@/features/ai/services/AIMonthlyDigestService';
import { AIService } from '@/features/ai/services/AIService';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

function doc(id: string) {
  return {
    id, uuid: `${id}-uuid`, title: MARK, currentVersion: 1, totalWords: 3,
    totalDuration: 1, sessionsCount: 1, firstSessionAt: Date.UTC(2026, 10, 10),
    lastSessionAt: Date.UTC(2026, 10, 10), tags: [], excludedFromAI: false,
    aiProcessed: true,
  } as never;
}

async function seed() {
  const db = await getLocalDb(UID);
  for (const store of ['documents', 'aiSummaries', 'aiTimeline', 'aiMonthlyDigest', 'aiPortrait', 'aiProfileFacets'] as const) await db.clear(store);
  for (const [id, date] of [[NOTE, '2026-11-10'], [OTHER, '2026-11-11']] as const) {
    await db.put('documents', doc(id));
    await db.put('aiSummaries', { documentId: id, documentUuid: `${id}-uuid`, summary: MARK, processedAt: 1 } as never);
    await db.put('aiTimeline', { documentId: id, date, month: MONTH, summary: MARK, facts: [], insights: [], themes: [], tone: 'neutral' } as never);
  }
  await db.put('aiMonthlyDigest', {
    month: MONTH, narrative: MARK, tones: [], themes: [], noteCount: 2,
    noteIds: [NOTE, OTHER], generatedAt: Date.now() - 48 * 60 * 60_000,
  } as never);
  return db;
}

describe('2026-12-13 rule 5: profile derivatives vs source purge', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    cloud.updates = [];
    setProfileLoaded(UID, true);
    setEncryptionEnabled(UID, false);
    setCloudSyncEnabled(UID, false);
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
    await seed();
  });
  afterEach(() => vi.restoreAllMocks());

  it('control: a portrait saved without a purge is mirrored to the cloud', async () => {
    await AIProfileService.savePortrait(MARK);
    await AIProfileService.syncPortraitToCloud(UID);
    expect(cloud.updates.some(u => u.table === 'users' && u.payload.ai_portrait === MARK)).toBe(true);
  });

  it('a portrait resumed after source purge is not recreated locally or mirrored to the cloud', async () => {
    const db = await getLocalDb(UID);
    const started = deferred();
    const release = deferred();
    const originalGetAll = db.getAll.bind(db);
    vi.spyOn(db, 'getAll').mockImplementation(((store: string, ...args: unknown[]) => {
      if (store === 'aiSummaries') {
        started.resolve();
        return release.promise.then(() => originalGetAll(store as never, ...args as never[]));
      }
      return originalGetAll(store as never, ...args as never[]);
    }) as never);

    const saving = AIProfileService.savePortrait(MARK);
    await started.promise;
    await purgeNoteDerivatives(NOTE, UID, { assumeDerivatives: true });
    expect(await db.get('aiPortrait', 'singleton')).toBeUndefined();
    cloud.updates = [];

    release.resolve();
    await saving;
    expect.soft(await db.get('aiPortrait', 'singleton'), 'portrait returned after source purge').toBeUndefined();
    await AIProfileService.syncPortraitToCloud(UID);
    expect.soft(cloud.updates.some(u => u.table === 'users' && u.payload.ai_portrait === MARK), 'portrait returned to the cloud after source purge').toBe(false);
  });

  it('a monthly digest resumed after source purge does not cancel its deletion', async () => {
    const db = await getLocalDb(UID);
    const started = deferred();
    const release = deferred();
    vi.spyOn(AIService, 'summarizeFacet').mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { ok: true, summary: MARK } as never;
    });

    const generating = AIMonthlyDigestService.generateForMonth(MONTH);
    await started.promise;
    await purgeNoteDerivatives(NOTE, UID, { assumeDerivatives: true });
    expect(await db.get('aiMonthlyDigest', MONTH)).toBeUndefined();

    release.resolve();
    await expect(generating).resolves.toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect.soft(await db.get('aiMonthlyDigest', MONTH), 'digest returned after source purge').toBeUndefined();
    expect.soft(readPersistedDeletes(UID)?.some(d => d.store === 'aiMonthlyDigest' && d.key === MONTH), 'digest deletion was converted into an upsert').toBe(true);
  });
});
