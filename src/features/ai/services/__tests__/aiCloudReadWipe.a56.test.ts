import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 16.12 (переделка подхода): одиночное чтение из облака `get()` у векторов и
// разборов клало ответ в локальную базу без стража — ответ, пришедший после
// «Удалить все данные ИИ» или уборки заметки, возвращал стёртое.

const UID = 'MARKER_A56_CLOUD_READ';
const h = vi.hoisted(() => ({ during: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_A56_CLOUD_READ' }) }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => doc,
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('@/core/data', () => ({
  DataProvider: new Proxy({} as Record<string, unknown>, {
    get: (_t, p: string) => {
      if (p === 'getEmbedding') {
        return async () => {
          await h.during?.();
          return { documentId: 'u1', vectorsJson: JSON.stringify([[0.1]]), model: 'm', dim: 1, processedAt: 1 };
        };
      }
      if (p === 'getSummary') {
        return async () => {
          await h.during?.();
          return { documentId: 'u1', summary: 'синтетика', tone: 'calm', themes: [], processedAt: 1 };
        };
      }
      return async () => undefined;
    },
  }),
}));

import { getLocalDb } from '@/core/storage/localDb';
import { AIEmbeddingService } from '@/features/ai/services/AIEmbeddingService';
import { AISummaryService } from '@/features/ai/services/AISummaryService';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';
import { purgeNoteDerivatives } from '@/core/services/noteDerivativePurge';

beforeEach(async () => {
  localStorage.clear();
  h.during = undefined;
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'local_n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
});

const count = async () => {
  const db = await getLocalDb(UID);
  return (await db.count('aiEmbeddings')) + (await db.count('aiSummaries'));
};

describe('a56: ответ облака после стирания не ложится в базу', () => {
  it('контроль: без стирания вектор и разбор берутся из облака', async () => {
    expect(await AIEmbeddingService.get('u1')).toBeTruthy();
    expect(await AISummaryService.get('u1')).toBeTruthy();
    expect(await count()).toBe(2);
  });

  it('«Удалить все данные ИИ», пока шёл запрос — ничего не записано', async () => {
    h.during = () => wipeLocalAiData(UID);
    await AIEmbeddingService.get('u1');
    h.during = () => wipeLocalAiData(UID);
    await AISummaryService.get('u1');
    expect(await count(), 'стёртое вернулось ответом облака').toBe(0);
  });

  it('уборка заметки (местный номер), пока шёл запрос по uuid — ничего не записано', async () => {
    h.during = () => purgeNoteDerivatives('local_n1', UID).then(() => undefined);
    await AIEmbeddingService.get('u1');
    h.during = () => purgeNoteDerivatives('local_n1', UID).then(() => undefined);
    await AISummaryService.get('u1');
    expect(await count(), 'убранное вернулось ответом облака').toBe(0);
  });

  // Пакет 0.11.57: свой разбор, появившийся за время запроса, облачная копия не затирает.
  it('свой разбор появился, пока шёл запрос — облачная копия не ложится поверх', async () => {
    const db = await getLocalDb(UID);
    h.during = async () => { await db.put('aiEmbeddings', { documentId: 'u1', vectors: [[9]], model: 'm', dim: 1, contentHash: 'local', processedAt: 9 } as never); };
    expect((await AIEmbeddingService.get('u1'))?.contentHash).toBe('local');
    h.during = async () => { await db.put('aiSummaries', { documentId: 'u1', summary: 'своя', tone: 'calm', themes: [], processedAt: 9 } as never); };
    expect((await AISummaryService.get('u1'))?.processedAt).toBe(9);
    expect((await db.get('aiEmbeddings', 'u1'))?.contentHash).toBe('local');
    expect((await db.get('aiSummaries', 'u1'))?.processedAt).toBe(9);
  });
});
