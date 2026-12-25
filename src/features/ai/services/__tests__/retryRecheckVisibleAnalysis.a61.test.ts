import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import { persistPendingLocalPurge, retryPendingLocalPurges, forgetIfVisibleToAI } from '../pendingLocalPurges';

// Аудит 0.11.61 (Н-2 Qoder, DA-1): в записи только часть `analysis`. Пока шла общая уборка,
// заметку вернули в ИИ и разобрали заново — удаление разбора перечитывает решение и не идёт.
// Мутация: убрать перечитку перед удалением разбора — красный (свежая сводка удалена).
const USER = 'user_a61_retry_an';
const DOC = 'local_doc_a61_retry_an';
const during = vi.hoisted(() => ({ hook: null as null | (() => Promise<void>) }));
vi.mock('../../../../core/services/noteDerivativePurge', async (orig) => {
  const real = await orig<typeof import('../../../../core/services/noteDerivativePurge')>();
  return {
    ...real,
    purgeNoteDerivatives: async (...a: Parameters<typeof real.purgeNoteDerivatives>) => {
      const r = await real.purgeNoteDerivatives(...a);
      if (during.hook) await during.hook();
      return r;
    },
  };
});
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: USER }) }));
vi.mock('../../../../core/data', () => ({
  DataProvider: { deleteSummary: vi.fn(), deleteEmbedding: vi.fn(), updateProfile: vi.fn().mockResolvedValue(undefined),
    getUserSummaries: vi.fn().mockResolvedValue([]), getLocalStoreRecords: vi.fn().mockResolvedValue([]), getPublicDocSummaries: vi.fn().mockResolvedValue([]) },
}));

describe('аудит 0.11.61 (Н-2): повтор только разбора перечитывает «ещё скрыта»', () => {
  it('вернули и разобрали заново за время уборки — свежая сводка живёт, запись забыта', async () => {
    const db = await getLocalDb(USER);
    await db.put('documents', { id: DOC, uuid: 'canon-a61-an', guestId: USER, title: 'synthetic', currentVersion: 1,
      totalWords: 1, totalDuration: 1, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [],
      excludedFromAI: true } as any);
    persistPendingLocalPurge(USER, DOC, { digestFailed: false, facetsFailed: false, portraitFailed: false, hadDerivatives: true } as any, true);
    during.hook = async () => {
      during.hook = null;
      const doc = await db.get('documents', DOC);
      await db.put('documents', { ...doc!, excludedFromAI: false, aiProcessed: true } as any);
      await forgetIfVisibleToAI(USER, DOC);
      await db.put('aiSummaries', { documentId: DOC, summary: 'fresh synthetic summary' } as any);
    };
    const r = await retryPendingLocalPurges(USER);
    expect(await db.get('aiSummaries', DOC)).toBeDefined();
    expect(r.forgotten).toBe(1);
  });
});
