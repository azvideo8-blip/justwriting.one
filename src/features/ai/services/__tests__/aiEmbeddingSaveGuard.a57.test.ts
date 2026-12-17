import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';

// Аудит 0.11.57 (Н-5): страж внутри транзакции save — единственная сверка по uuid
// заметки на этом пути — не держался ни одним тестом.
const UID = 'MARKER_A57_EMB_GUARD';
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'MARKER_A57_EMB_GUARD' }) }));
vi.mock('@/core/sync/cloudSyncEnabled', () => ({ cloudSyncEnabled: () => false }));
const { getLocalDb } = await import('@/core/storage/localDb');
const { AIEmbeddingService } = await import('@/features/ai/services/AIEmbeddingService');

describe('a57: AIEmbeddingService.save сверяет страж по обоим номерам в транзакции', () => {
  it('уборка заметки по uuid — вектор не пишется', async () => {
    const db = await getLocalDb(UID);
    await db.clear('aiEmbeddings');
    await db.put('documents', { id: 'n1', uuid: 'u-a57', title: 't', currentVersion: 1, tags: [] } as never);
    const guard = { current: (ids?: readonly string[]) => !ids?.includes('u-a57') };
    await AIEmbeddingService.save({ documentId: 'n1', vectors: [[1]], model: 'm', dim: 1, contentHash: 'h', processedAt: 1 } as never, guard as never);
    expect(await db.count('aiEmbeddings')).toBe(0);
  });
});
