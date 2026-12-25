// Аудит 0.11.61 (Н-2 Qoder, DA-1): повтор ждёт замок граней; заметку вернули и разобрали заново.
// Мутации: убрать перечитку внутри замка граней — красный (заметку вырезало из грани);
// без перечитки вообще (прежний код) — красный (свежая сводка удалена).
import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import { withFacetLock, writeFacetStore } from '../../../../core/services/facetLock';
import { persistPendingLocalPurge, retryPendingLocalPurges, forgetIfVisibleToAI } from '../pendingLocalPurges';

const USER = 'user_a61_retry';
const DOC = 'local_doc_a61_retry';
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: USER }) }));
vi.mock('../../../../core/data', () => ({
  DataProvider: { deleteSummary: vi.fn(), deleteEmbedding: vi.fn(), updateProfile: vi.fn().mockResolvedValue(undefined),
    getUserSummaries: vi.fn().mockResolvedValue([]), getLocalStoreRecords: vi.fn().mockResolvedValue([]), getPublicDocSummaries: vi.fn().mockResolvedValue([]) },
}));

describe('аудит 0.11.61 (Н-2 Qoder, DA-1): повтор перечитывает «ещё скрыта» перед каждой частью', () => {
  it('заметку вернули и разобрали заново, пока повтор ждал замок граней — свежая сводка живёт', async () => {
    const db = await getLocalDb(USER);
    await db.put('documents', { id: DOC, uuid: 'canon-aud61b', guestId: USER, title: 'synthetic', currentVersion: 1,
      totalWords: 1, totalDuration: 1, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [],
      excludedFromAI: true } as any);
    await writeFacetStore(st => st.put({ id: 'f-a61', label: 'Тема', summary: 's', centroid: [], noteIds: [DOC, 'other'], noteCount: 2, firstAt: 1, lastAt: 1, updatedAt: 1, buildId: 'b' } as any));
    persistPendingLocalPurge(USER, DOC, { digestFailed: false, facetsFailed: true, portraitFailed: false, hadDerivatives: true } as any, true);

    let release!: () => void;
    const held = withFacetLock(() => new Promise<void>(r => { release = r; })); // пересказ граней держит замок
    const retry = retryPendingLocalPurges(USER);
    await new Promise(r => setTimeout(r, 50));
    // пока повтор ждёт: вернули в ИИ, разобрали заново
    const doc = await db.get('documents', DOC);
    await db.put('documents', { ...doc!, excludedFromAI: false, aiProcessed: true } as any);
    await forgetIfVisibleToAI(USER, DOC);
    await db.put('aiSummaries', { documentId: DOC, summary: 'fresh synthetic summary' } as any);
    release(); await held;
    const r = await retry;
    expect(await db.get('aiSummaries', DOC)).toBeDefined();
    // Уборка граней тоже перечитала решение (внутри замка) — вернувшаяся заметка в грани осталась.
    expect((await db.get('aiProfileFacets', 'f-a61'))?.noteIds).toContain(DOC);
    expect(r.forgotten).toBe(1);
  });
});
