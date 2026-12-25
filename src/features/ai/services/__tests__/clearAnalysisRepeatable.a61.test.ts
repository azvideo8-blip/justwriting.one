import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import { DataProvider } from '../../../../core/data';

// Аудит 0.11.61 (Н-1): «Удалить разбор» кнопкой архива при сбое удаления сводки — «разобрано»
// остаётся, кнопку можно нажать снова. Мутация: снимать aiProcessed без проверки localFailed — красный.
const USER = 'user_a61_clear';
const DOC = 'local_doc_a61_clear';
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: USER }) }));
vi.mock('../../../../core/data', () => ({
  DataProvider: {
    deleteSummary: vi.fn().mockResolvedValue(undefined),
    deleteEmbedding: vi.fn().mockResolvedValue(undefined),
    getUserSummaries: vi.fn().mockResolvedValue([]),
    getLocalStoreRecords: vi.fn().mockResolvedValue([]),
    getPublicDocSummaries: vi.fn().mockResolvedValue([]),
    updateProfile: vi.fn().mockResolvedValue(undefined),
  },
}));

let refuse = false;
let origDelete: IDBObjectStore['delete'];

describe('аудит 0.11.61 (Н-1): «Удалить разбор» при сбое удаления сводки', () => {
  beforeEach(async () => {
    localStorage.clear();
    const db = await getLocalDb(USER);
    await db.clear('documents'); await db.clear('aiSummaries');
    await db.put('documents', { id: DOC, uuid: 'canon-aud61', guestId: USER, title: 'synthetic', currentVersion: 1,
      totalWords: 1, totalDuration: 1, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [],
      aiProcessed: true, excludedFromAI: false } as any);
    await db.put('aiSummaries', { documentId: DOC, summary: 'synthetic summary' } as any);
    origDelete = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, ...a) {
      if (refuse && this.name === 'aiSummaries') throw new DOMException('refused', 'UnknownError');
      return origDelete.apply(this, a as [IDBValidKey]);
    });
  });
  afterEach(() => { refuse = false; vi.restoreAllMocks(); });

  it('сводка осталась — «разобрано» не снимается, повтор дочищает', async () => {
    const { NoteAnalysisService } = await import('../NoteAnalysisService');
    refuse = true;
    const res = await NoteAnalysisService.clearAnalysis(DOC); // так зовёт ArchivePage.tsx:561/608
    refuse = false;
    const db = await getLocalDb(USER);
    expect(res.localFailed).toBe(true);
    expect(await db.get('aiSummaries', DOC)).toBeDefined();
    expect((await db.get('documents', DOC))?.aiProcessed).toBe(true);
    // Повтор, когда хранилище ответило, — убирает всё и снимает «разобрано».
    const again = await NoteAnalysisService.clearAnalysis(DOC);
    expect(again.localFailed).toBe(false);
    expect(await db.get('aiSummaries', DOC)).toBeUndefined();
    expect((await db.get('documents', DOC))?.aiProcessed).toBeUndefined();
  });
  it('облако не убрало портрет — повторное нажатие убирает его снова (след «разобрано» не потерян)', async () => {
    const { NoteAnalysisService } = await import('../NoteAnalysisService');
    const db = await getLocalDb(USER);
    await db.put('aiPortrait', { id: 'singleton', text: 'synthetic portrait', updatedAt: 1 } as any);
    vi.mocked(DataProvider.updateProfile).mockRejectedValueOnce(new Error('SYNTHETIC_PROFILE_DOWN'));
    const first = await NoteAnalysisService.clearAnalysis(DOC);
    expect(first.localFailed).toBe(true);
    expect((await db.get('documents', DOC))?.aiProcessed).toBe(true);
    vi.mocked(DataProvider.updateProfile).mockClear();
    const again = await NoteAnalysisService.clearAnalysis(DOC);
    expect(again.localFailed).toBe(false);
    expect(DataProvider.updateProfile).toHaveBeenCalledWith(USER, { aiPortrait: null });
    expect((await db.get('documents', DOC))?.aiProcessed).toBeUndefined();
  });
});
