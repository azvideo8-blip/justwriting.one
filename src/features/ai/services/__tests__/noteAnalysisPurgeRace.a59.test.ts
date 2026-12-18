// Аудит 0.11.59 (Н-1, Qoder DeepSeek-Flash): второй вход уборки производных —
// `clearAnalysis → purgeAnalysisDerivatives` — писал `aiThemeLedger` из снимка, и две
// уборки внахлёст (корзина удаляет заметки параллельно) возвращали улику соседней.
// Мутация: писать из снимка `t` вместо свежей строки — первый тест красный (['n2']).
// Счёт в строке больше числа улик: иначе строку удаляет обнуление счёта, и снимок не виден.
import 'fake-indexeddb/auto';
import { it, expect, vi, beforeEach } from 'vitest';

const UID = 'a59-purge-user';
vi.mock('@/core/auth', () => ({ getCurrentUser: () => ({ uid: 'a59-purge-user' }) }));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('@/core/data', () => ({
  DataProvider: { deleteSummary: vi.fn().mockResolvedValue(undefined), deleteEmbedding: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/features/ai/services/AILexiconService', () => ({ AILexiconService: { clearCache: () => {} } }));

const { getLocalDb } = await import('@/core/storage/localDb');
const { NoteAnalysisService } = await import('@/features/ai/services/NoteAnalysisService');

beforeEach(async () => {
  localStorage.clear();
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiThemeLedger', 'lifeStory', 'aiBeliefs', 'aiTimeline', 'aiSummaries', 'aiEmbeddings'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
  await db.put('documents', { id: 'n2', uuid: 'u2', title: 't', currentVersion: 1, tags: [] } as never);
  await db.put('aiThemeLedger', { id: 't1', count: 5, evidence: [{ noteId: 'n1' }, { noteId: 'n2' }] } as never);
});

it('две уборки clearAnalysis внахлёст не возвращают улику соседней заметки', async () => {
  const db = await getLocalDb(UID);
  const orig = db.getAll;
  let done = false;
  (db as unknown as { getAll: unknown }).getAll = (async (s: never, ...rest: never[]) => {
    const rows = await orig(s, ...rest);
    if ((s as string) === 'aiThemeLedger' && !done) {
      done = true;
      await NoteAnalysisService.clearAnalysis('n2');
    }
    return rows;
  });
  try {
    await NoteAnalysisService.clearAnalysis('n1');
  } finally {
    (db as unknown as { getAll: unknown }).getAll = orig;
  }
  expect(done).toBe(true);
  const row = await db.get('aiThemeLedger', 't1') as { evidence?: { noteId: string }[] } | undefined;
  expect(row?.evidence?.map(e => e.noteId) ?? [], 'обе заметки убраны — строка должна быть удалена').toEqual([]);
});

it('одна уборка: улика убрана, счёт уменьшен на число убранных', async () => {
  const db = await getLocalDb(UID);
  await db.put('aiThemeLedger', { id: 't2', count: 3, evidence: [{ noteId: 'n1' }, { noteId: 'n2' }, { noteId: 'n3' }] } as never);
  await NoteAnalysisService.clearAnalysis('n1');
  const row = await db.get('aiThemeLedger', 't2') as { count: number; evidence: { noteId: string }[] };
  expect(row.evidence.map(e => e.noteId)).toEqual(['n2', 'n3']);
  expect(row.count).toBe(2);
});
