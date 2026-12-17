import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 0.11.57: ручная выгрузка шла по снимку прохода — новый разбор, выгруженный
// своей записью, затирался в облаке старым из снимка (у векторов новый ещё и
// получал отметку «выгружено» и не уезжал повторно). Окно «новый выгружен, пока старый
// уже летит» не закрыто — см. isLatestVersion.
const UID = 'MARKER_A57_MANUAL_SYNC';
const DOC_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000a7';
const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  during: undefined as undefined | (() => Promise<void>),
}));
const onSend = async (payload: Record<string, unknown>) => { h.sent.push(payload.processedAt); };

vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_A57_MANUAL_SYNC' }) }));
vi.mock('@/core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => true }));
vi.mock('@/core/crypto/cryptoHelpers', () => ({
  // Новый разбор появляется, пока проход готовит (шифрует) старый к отправке.
  maybeEncrypt: async (p: Record<string, unknown>) => { const f = h.during; h.during = undefined; if (f) await f(); return p; },
  maybeDecrypt: async (p: Record<string, unknown>) => p,
  getEncryptionEnabled: () => false,
  DecryptionError: class extends Error {},
}));
vi.mock('@/core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('@/core/data', () => ({
  DataProvider: {
    saveSummary: (_u: string, _id: string, p: Record<string, unknown>) => onSend(p),
    saveEmbedding: (_u: string, _id: string, p: Record<string, unknown>) => onSend(p),
    getUserDocuments: async () => [],
    listSummaryDocumentIds: async () => [],
    listEmbeddingDocumentIds: async () => [],
    listTombstonedDocumentUuids: async () => [],
  },
}));

const { getLocalDb } = await import('@/core/storage/localDb');
const { AIDerivedDataSyncService } = await import('@/features/ai/services/AIDerivedDataSyncService');
const { saveSummaryToCloud } = await import('@/features/ai/services/AISummaryService');
const { AIEmbeddingService } = await import('@/features/ai/services/AIEmbeddingService');

const summary = (at: number) => ({ documentId: 'n1', documentUuid: DOC_UUID, summary: 'синтетика', tone: 't', frequentWords: [], insights: [], themes: [], extractedFacts: [], contentHash: `h${at}`, processedAt: at });
const vector = (at: number) => ({ documentId: 'n1', documentUuid: DOC_UUID, vectors: [[at]], model: 'm', dim: 1, contentHash: `h${at}`, processedAt: at });

describe('a57: ручная выгрузка не кладёт в облако старое поверх нового', () => {
  beforeEach(async () => {
    h.sent = []; h.during = undefined; localStorage.clear();
    const db = await getLocalDb(UID);
    for (const s of ['documents', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
    await db.put('documents', { id: 'n1', uuid: DOC_UUID, title: 't', currentVersion: 1, tags: [], aiProcessed: true } as never);
  });

  it('разборы: последним в облако уходит новый', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiSummaries', summary(1) as never);
    // Новый разбор пишется и выгружается сам, пока проход везёт старый.
    h.during = async () => { await db.put('aiSummaries', summary(2) as never); await saveSummaryToCloud(UID, summary(2) as never); };
    await AIDerivedDataSyncService.syncAllSummaries(UID);
    expect(h.sent.at(-1), `отправки: ${h.sent.join(',')}`).toBe(2);
  });

  it('векторы: последним в облако уходит новый', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiEmbeddings', vector(1) as never);
    h.during = () => AIEmbeddingService.save(vector(2) as never);
    await AIDerivedDataSyncService.syncAllEmbeddings(UID);
    expect((await db.get('aiEmbeddings', 'n1'))?.contentHash).toBe('h2');
    expect(h.sent.at(-1), `отправки: ${h.sent.join(',')}`).toBe(2);
  });
});
