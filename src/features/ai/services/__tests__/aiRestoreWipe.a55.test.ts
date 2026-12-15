import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 15.12-2 (Н-1): забор из облака, начатый до «Удалить все данные ИИ» или уборки
// заметки, не возвращает стёртое. Мутация: снять проверку `run.current` у разборов → красный.
const UID = 'MARKER_AUD55_RESTORE_UID';
const h = vi.hoisted(() => ({ summaries: [] as Array<Record<string, unknown>>, rows: [] as Array<Record<string, unknown>>, onDecrypt: undefined as undefined | (() => Promise<void>) }));

vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_AUD55_RESTORE_UID' }) }));
vi.mock('@/core/data', () => ({
  DataProvider: new Proxy(
    { getUserSummaries: async () => h.summaries, getLocalStoreRecords: async () => h.rows, getLocalStoreDeletionsSince: async () => [], getUserEmbeddingsSince: async () => [] } as Record<string, unknown>,
    { get: (t, p: string) => (p in t ? t[p] : async () => undefined) },
  ),
}));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  getEncryptionEnabled: () => false,
  maybeDecrypt: async (doc: Record<string, unknown>) => { const f = h.onDecrypt; h.onDecrypt = undefined; await f?.(); return doc; },
  maybeEncrypt: async (doc: Record<string, unknown>) => doc,
}));
vi.mock('@/core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn(), isVaultLockedFailure: () => false }));
vi.mock('@/shared/errors/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/features/ai/utils/embeddingIndexer', () => ({ sha256Hex: async (s: string) => s }));

import { getLocalDb } from '@/core/storage/localDb';
import { restoreAIDataFromCloud } from '@/features/ai/services/AIRestoreService';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';
import { purgeNoteDerivatives } from '@/core/services/noteDerivativePurge';
import { bumpDerivedGeneration } from '@/core/ai/derivedGeneration';

beforeEach(async () => {
  localStorage.clear(); h.onDecrypt = undefined;
  const db = await getLocalDb(UID);
  h.rows = [];
  for (const s of ['documents', 'aiSummaries', 'aiTimeline', 'aiChatMemory', 'aiCommitments'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [], lastSessionAt: 1 } as never);
  h.summaries = [{ id: 'u1', documentUuid: 'u1', documentId: 'n1', summary: 'синтетика', processedAt: 5, stampedAt: 5000 }];
});

describe('aud 15.12-2: забор разборов против стирания', () => {
  it('контроль: без стирания разбор применяется', async () => {
    await restoreAIDataFromCloud(UID);
    expect(await (await getLocalDb(UID)).count('aiSummaries')).toBe(1);
  });

  it('«Удалить все данные ИИ» посреди забора — разбор не возвращается на устройство', async () => {
    h.onDecrypt = () => wipeLocalAiData(UID);
    await restoreAIDataFromCloud(UID);
    expect(await (await getLocalDb(UID)).count('aiSummaries'), 'стёртый разбор вернулся забором').toBe(0);
  });

  it('скрытие заметки (уборка) посреди забора — разбор не возвращается', async () => {
    h.onDecrypt = async () => {
      const db = await getLocalDb(UID);
      await db.put('documents', { ...(await db.get('documents', 'n1'))!, excludedFromAI: true } as never);
      await purgeNoteDerivatives('n1', UID);
    };
    await restoreAIDataFromCloud(UID);
    expect(await (await getLocalDb(UID)).count('aiSummaries'), 'разбор скрытой заметки вернулся забором').toBe(0);
  });

  it('память из облака после «Удалить все данные ИИ» посреди забора не возвращается', async () => {
    h.summaries = [];
    h.rows = [{
      store: 'aiChatMemory', key: 'mem1', stamped_at: 3000,
      payload: { data: JSON.stringify({ id: 'mem1', text: 'синтетическая память', updatedAt: 3000 }), updatedAt: 3000 },
    }];
    h.onDecrypt = () => wipeLocalAiData(UID);
    const res = await restoreAIDataFromCloud(UID);
    expect(await (await getLocalDb(UID)).count('aiChatMemory'), 'стёртая память вернулась забором').toBe(0);
    expect(res.maxUpdatedAt, 'отказ держит курсор').toBeLessThan(3000);
    expect(res.failed, 'стирание — не сбой записи').toBe(0);
  });

  // Ревью 0.11.56: план скрытой посреди забора заметки не возвращается.
  // Мутация: `run.current()` без номера заметки плана → красный.
  it('план заметки, убранной посреди забора, не возвращается', async () => {
    h.summaries = [];
    h.rows = [{
      store: 'aiCommitments', key: 'c1', stamped_at: 3000,
      payload: { data: JSON.stringify({ id: 'c1', text: 'синтетический план', documentId: 'n1', createdAt: 1, date: '2026-12-01', status: 'open', updatedAt: 3000 }), updatedAt: 3000 },
    }];
    h.onDecrypt = async () => { bumpDerivedGeneration(UID, 'n1'); };
    const res = await restoreAIDataFromCloud(UID);
    expect(await (await getLocalDb(UID)).count('aiCommitments'), 'план убранной заметки вернулся').toBe(0);
    expect(res.failed).toBe(0);
  });
});
