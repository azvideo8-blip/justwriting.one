// Аудит 13.12 (правило 5, Н-1): разбор или вектор, досчитанный после «Удалить все данные ИИ»
// или «Удалить разбор», не возвращается ни локально, ни в облако. Тест аудитора, перенесён.
// Мутации: убрать bumpDerivedGeneration из purgeNoteDerivatives / stopInFlightAiWrites из
// wipeLocalAiData / проверку guard в NoteAnalysisService и embeddingIndexer → красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';

const UID = 'MARKER_DAILY_2026_12_13_USER';
const NOTE = 'MARKER_DAILY_2026_12_13_NOTE';
const MARK = 'MARKER_DAILY_2026_12_13_TEXT'.repeat(3);
const WIPED_AT = '2026-12-13T05:00:00.000000+00:00';
const cloud = vi.hoisted(() => ({ rows: [] as Array<{ table: string; payload: Record<string, unknown> }> }));

vi.mock('@/core/supabase/client', () => ({
  getSupabase: () => ({
    from(table: string) {
      let op = 'select';
      let payload: Record<string, unknown> | undefined;
      const q = {
        upsert(value: Record<string, unknown>) { op = 'upsert'; payload = value; return q; },
        delete() { op = 'delete'; return q; },
        update(value: Record<string, unknown>) { op = 'update'; payload = value; return q; },
        eq() { return q; },
        select() { return q; },
        then(resolve: (value: unknown) => void) {
          if (op === 'upsert' || op === 'update') {
            if (op === 'upsert') cloud.rows.push({ table, payload: payload! });
            resolve({ data: [], error: null });
          } else if (op === 'delete') {
            cloud.rows = cloud.rows.filter(r => r.table !== table);
            resolve({ data: [], error: null });
          } else resolve({ data: [], error: null });
        },
      };
      return q;
    },
    rpc: async () => ({ data: { wiped_at: WIPED_AT }, error: null }),
  }),
}));

import * as authModule from '@/core/auth';
import { getLocalDb } from '@/core/storage/localDb';
import { DataProvider } from '@/core/data';
import { setCloudSyncEnabled } from '@/core/sync/cloudSyncEnabled';
import { setIndexingConsent } from '@/core/ai/indexingConsent';
import { markAiWipeSeen } from '@/core/ai/aiWipeSeen';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';
import { indexDocument } from '@/features/ai/utils/embeddingIndexer';
import { AIService } from '@/features/ai/services/AIService';
import { NoteAnalysisService } from '@/features/ai/services/NoteAnalysisService';
import { setEncryptionEnabled, setProfileLoaded } from '@/core/crypto/cryptoHelpers';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

async function seed() {
  const db = await getLocalDb(UID);
  for (const store of ['documents', 'versions', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(store);
  await db.put('documents', {
    id: NOTE, uuid: '00000000-0000-4000-8000-000000000013', title: MARK,
    currentVersion: 1, totalWords: 3, totalDuration: 1, sessionsCount: 1,
    firstSessionAt: 1, lastSessionAt: 1, tags: [], excludedFromAI: false,
  } as never);
  await db.put('versions', { id: 'v1', documentId: NOTE, version: 1, content: MARK, createdAt: 1 } as never);
  await db.put('aiSummaries', { documentId: NOTE, documentUuid: '00000000-0000-4000-8000-000000000013', summary: MARK, processedAt: 1 } as never);
  setIndexingConsent(UID, 'granted');
  setCloudSyncEnabled(UID, true);
  return db;
}

describe('2026-12-13 rule 5: an in-flight indexer after AI wipe', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    setProfileLoaded(UID, true);
    setEncryptionEnabled(UID, false);
    cloud.rows = [];
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
    await seed();
  });
  afterEach(() => vi.restoreAllMocks());

  it('control: an embedding that finishes without a wipe is written locally and to the cloud', async () => {
    vi.spyOn(AIService, 'embed').mockResolvedValue({ ok: true, vectors: [[0.1]], chunks: [MARK], model: 'test', dim: 1 } as never);
    await expect(indexDocument(NOTE)).resolves.toBe('ok');
    expect(cloud.rows.filter(r => r.table === 'ai_embeddings')).toHaveLength(1);
  });

  it('an embedding that finishes after «Удалить все данные ИИ» is not written back locally or to the cloud', async () => {
    const started = deferred();
    const release = deferred();
    vi.spyOn(AIService, 'embed').mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { ok: true, vectors: [[0.1]], chunks: [MARK], model: 'test', dim: 1 } as never;
    });

    const indexing = indexDocument(NOTE);
    await started.promise;
    const wipedAt = await DataProvider.updateAiWipeMark();
    await DataProvider.deleteAllEmbeddings(UID);
    await DataProvider.deleteAllSummaries(UID);
    await wipeLocalAiData(UID);
    markAiWipeSeen(UID, wipedAt);
    const db = await getLocalDb(UID);
    expect(await db.count('aiEmbeddings')).toBe(0);
    expect(cloud.rows.filter(r => r.table === 'ai_embeddings')).toHaveLength(0);

    release.resolve();
    // Стирание пришло посреди индексации — вектор пропущен, а не записан.
    await expect(indexing).resolves.toBe('skip');
    expect.soft(await db.count('aiEmbeddings'), 'vector returned after the wipe').toBe(0);
    expect.soft(cloud.rows.filter(r => r.table === 'ai_embeddings'), 'vector returned to the cloud after the wipe').toHaveLength(0);
  });

  it('a summary that finishes after «Удалить разбор» is not written back locally or to the cloud', async () => {
    const started = deferred();
    const release = deferred();
    vi.spyOn(AIService, 'summarize').mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { ok: true, summary: {
        summary: MARK, tone: 'neutral', frequentWords: [MARK], insights: [],
        themes: [], extractedFacts: [], commitments: [],
      } } as never;
    });
    vi.spyOn(AIService, 'embed').mockResolvedValue({ ok: false, error: 'MARKER_TEST' } as never);

    const analysis = NoteAnalysisService.analyze(NOTE);
    await started.promise;
    await NoteAnalysisService.clearAnalysis(NOTE);
    const db = await getLocalDb(UID);
    expect(await db.count('aiSummaries')).toBe(0);

    release.resolve();
    await analysis;
    expect.soft(await db.count('aiSummaries'), 'summary returned after clearAnalysis').toBe(0);
    expect.soft(cloud.rows.filter(r => r.table === 'ai_summaries'), 'summary returned to the cloud after clearAnalysis').toHaveLength(0);
  });

  it('a summary that finishes after «Удалить все данные ИИ» is not written back locally or to the cloud', async () => {
    const started = deferred();
    const release = deferred();
    vi.spyOn(AIService, 'summarize').mockImplementation(async () => {
      started.resolve();
      await release.promise;
      return { ok: true, summary: {
        summary: MARK, tone: 'neutral', frequentWords: [MARK], insights: [],
        themes: [], extractedFacts: [], commitments: [],
      } } as never;
    });
    vi.spyOn(AIService, 'embed').mockResolvedValue({ ok: false, error: 'MARKER_TEST' } as never);

    const analysis = NoteAnalysisService.analyze(NOTE);
    await started.promise;
    const wipedAt = await DataProvider.updateAiWipeMark();
    await DataProvider.deleteAllEmbeddings(UID);
    await DataProvider.deleteAllSummaries(UID);
    await wipeLocalAiData(UID);
    markAiWipeSeen(UID, wipedAt);
    const db = await getLocalDb(UID);
    expect(await db.count('aiSummaries')).toBe(0);

    release.resolve();
    await analysis;
    expect.soft(await db.count('aiSummaries'), 'summary returned after the wipe').toBe(0);
    expect.soft(cloud.rows.filter(r => r.table === 'ai_summaries'), 'summary returned to the cloud after the wipe').toHaveLength(0);
  });
});
