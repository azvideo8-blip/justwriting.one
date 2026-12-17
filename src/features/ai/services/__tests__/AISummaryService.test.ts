import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockGet,
  mockPut,
  mockDelete,
  mockGetAll,
  mockSetDoc,
  mockGetDoc,
  mockCurrentUser,
  mockMaybeEncrypt,
  mockMaybeDecrypt,
} = vi.hoisted(() => {
  return {
    mockGet: vi.fn(),
    mockPut: vi.fn(),
    mockDelete: vi.fn(),
    mockGetAll: vi.fn(),
    mockSetDoc: vi.fn(),
    mockGetDoc: vi.fn(),
    mockCurrentUser: { uid: 'test-user-123' },
    mockMaybeEncrypt: vi.fn((data) => Promise.resolve({ ...data, encrypted: true })),
    mockMaybeDecrypt: vi.fn((data) => Promise.resolve({ ...data, decrypted: true })),
  };
});

vi.mock('../../../../core/storage/localDb', async (orig) => ({
  ...(await orig<typeof import('../../../../core/storage/localDb')>()),
  getLocalDb: async () => ({
    get: mockGet,
    put: mockPut,
    delete: mockDelete,
    getAll: mockGetAll,
    transaction: () => ({
      objectStore: (name: string) => ({
        get: (id: string) => mockGet(name, id),
        put: (row: unknown) => mockPut(name, row),
        // Аудит 16.12: putDerived ищет заметку и по uuid.
        index: () => ({ get: async () => undefined }),
      }),
      done: Promise.resolve(),
    }),
  }),
}));

vi.mock('../../../../core/data', () => ({
  DataProvider: {
    saveSummary: mockSetDoc,
    getSummary: mockGetDoc,
  },
}));

vi.mock('../../../../core/auth', () => ({
  getCurrentUser: () => mockCurrentUser,
}));

vi.mock('../../../../core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: mockMaybeEncrypt,
  maybeDecrypt: mockMaybeDecrypt,
}));

import { AISummaryService, decodeCloudSummary } from '../AISummaryService';

describe('AISummaryService', () => {
  const dummySummary = {
    documentId: 'doc-123',
    tone: 'neutral',
    frequentWords: ['hello', 'world'],
    insights: ['insight 1'],
    themes: ['theme 1'],
    extractedFacts: ['fact 1'],
    processedAt: 1672531200000,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('auto_sync_enabled', 'true');
    // Real IDB getAll() always returns an array (empty if no records), never undefined.
    mockGetAll.mockResolvedValue([]);
  });

  describe('get', () => {
    it('returns local summary if available', async () => {
      mockGet.mockResolvedValue(dummySummary);

      const res = await AISummaryService.get('doc-123');
      expect(res).toEqual(dummySummary);
      expect(mockGet).toHaveBeenCalledWith('aiSummaries', 'doc-123');
      expect(mockGetDoc).not.toHaveBeenCalled();
    });

    it('fetches from cloud if not available locally and user is logged in', async () => {
      mockGet.mockResolvedValue(undefined);
      mockGetDoc.mockResolvedValue({ ...dummySummary, encrypted: true });

      const res = await AISummaryService.get('doc-123');
      expect(res).toEqual({
        documentId: 'doc-123',
        tone: 'neutral',
        frequentWords: ['hello', 'world'],
        insights: ['insight 1'],
        themes: ['theme 1'],
        extractedFacts: ['fact 1'],
            processedAt: 1672531200000,
      });

      expect(mockGetDoc).toHaveBeenCalled();
      expect(mockMaybeDecrypt).toHaveBeenCalled();
      expect(mockPut).toHaveBeenCalledWith('aiSummaries', expect.any(Object));
    });
  });

  describe('save', () => {
    it('saves locally and encrypts + syncs to firestore', async () => {
      mockPut.mockResolvedValue(undefined);
      mockSetDoc.mockResolvedValue(undefined);
      // У заметки есть постоянный номер — в проде он есть всегда, и именно его
      // требует политика доступа при записи сводки в облако.
      // Разбор в фейке — то, что записала save (перечитка версии перед выгрузкой,
      // аудит 0.11.57/0.11.58: выгружается только строка, что лежит в базе).
      mockGet.mockImplementation(async (store: string) => (store === 'documents'
        ? { id: 'doc-123', uuid: 'uuid-123' }
        : mockPut.mock.calls.filter(c => c[0] === store).at(-1)?.[1]));

      await AISummaryService.save(dummySummary);

      expect(mockPut).toHaveBeenCalledWith('aiSummaries', { ...dummySummary, documentUuid: 'uuid-123' });
      expect(mockMaybeEncrypt).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: 'doc-123' }),
        ['summary', 'tone', 'echo', 'eventDate', 'quotableSentence', 'contentHash'], // R3-4
        ['frequentWords', 'authorPhrases', 'insights', 'themes', 'extractedFacts', 'commitments'],
        'test-user-123',
      );
      expect(mockSetDoc).toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('deletes summary from local database', async () => {
      mockDelete.mockResolvedValue(undefined);
      await AISummaryService.delete('doc-123');
      expect(mockDelete).toHaveBeenCalledWith('aiSummaries', 'doc-123');
    });
  });

  describe('hasAll', () => {
    it('returns a map of existing summaries', async () => {
      mockGetAll.mockResolvedValue([dummySummary]);
      const map = await AISummaryService.hasAll();
      expect(map).toEqual({ 'doc-123': true });
    });
  });
});

// G4 задумывался ради этого случая: сводка, восстановленная на другом
// устройстве, должна найти свою заметку по каноничному id. Поле объявлялось
// локально, но в облако не уходило — firestore.rules ограничивает набор полей
// через hasOnly, а тип облачной записи исключал его через Omit. Значит
// восстановленная сводка приезжала без uuid и подбиралась сшивкой по хешу
// текста — ровно то, что G4 и должен был убрать.
describe('documentUuid survives the round trip through the cloud', () => {
  it('is read back off a cloud summary', async () => {
    mockMaybeDecrypt.mockImplementation(async (d: Record<string, unknown>) => d);

    const decoded = await decodeCloudSummary(
      { documentId: 'doc-1', documentUuid: 'uuid-1', tone: 'calm', processedAt: 1 },
      'doc-1',
    );

    expect(decoded.documentUuid).toBe('uuid-1');
  });

  it('is absent when the cloud record has none, rather than invented', async () => {
    mockMaybeDecrypt.mockImplementation(async (d: Record<string, unknown>) => d);

    const decoded = await decodeCloudSummary(
      { documentId: 'doc-1', tone: 'calm', processedAt: 1 },
      'doc-1',
    );

    expect(decoded.documentUuid).toBeUndefined();
  });

  it('MB-5: старая облачная сводка с echo читается, echo в результат не идёт', async () => {
    mockMaybeDecrypt.mockImplementation(async (d: Record<string, unknown>) => d);

    const decoded = await decodeCloudSummary(
      { documentId: 'doc-1', tone: 'calm', processedAt: 1, summary: 'суть', echo: 'старое эхо', insights: ['и'] },
      'doc-1',
    );

    expect(decoded).toMatchObject({ documentId: 'doc-1', tone: 'calm', summary: 'суть', insights: ['и'] });
    expect(decoded).not.toHaveProperty('echo');
  });

  it('F-040: decodes missing processedAt as 0 instead of Date.now()', async () => {
    mockMaybeDecrypt.mockImplementation(async (d: Record<string, unknown>) => d);

    const decoded = await decodeCloudSummary(
      { documentId: 'doc-no-ts', tone: 'calm' },
      'doc-no-ts',
    );

    expect(decoded.processedAt).toBe(0);
  });
});
