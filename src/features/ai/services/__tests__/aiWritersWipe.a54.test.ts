import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const UID = 'MARKER_A54_MEMORY_USER';
const DID = 'd_audit_mem';
const MARK = 'MARKER_A54_MEMORY';

const { extractMock, embedMock, syncSpy } = vi.hoisted(() => ({
  extractMock: vi.fn(),
  embedMock: vi.fn(),
  syncSpy: vi.fn(),
}));

vi.mock('@/features/ai/services/AIService', () => ({
  AIService: {
    extractChatMemory: (...a: unknown[]) => extractMock(...a),
    embed: (...a: unknown[]) => embedMock(...a),
  },
}));
vi.mock('@/core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: (...a: unknown[]) => syncSpy(...a), scheduleStoreDelete: vi.fn() },
  cloudBaseOf: (x: unknown) => x,
}));

import * as authModule from '@/core/auth';
import { getLocalDb } from '@/core/storage/localDb';
import { setIndexingConsent } from '@/core/ai/indexingConsent';
import { wipeLocalAiData } from '@/features/auth/services/aiLocalWipe';
import { AIChatMemoryService } from '@/features/ai/services/AIChatMemoryService';
import { bumpDerivedGeneration, derivedWriteGuard } from '@/core/ai/derivedGeneration';
import { AICommitmentService } from '@/features/ai/services/AICommitmentService';
import { AISummaryService } from '@/features/ai/services/AISummaryService';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

const messages = [
  { id: 'm1', role: 'user', content: `Первая реплика достаточно длинная ${MARK}` },
  { id: 'm2', role: 'assistant', content: 'Понятно, расскажи подробнее' },
  { id: 'm3', role: 'user', content: `Вторая реплика тоже достаточно длинная ${MARK}` },
];

async function seed() {
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiDialogues', 'aiChatMemory', 'aiProfileFacets', 'aiCommitments'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 'Заметка', currentVersion: 1, tags: [] } as never);
  await db.put('aiDialogues', {
    id: DID, title: 'Разговор', personaId: 'p1', personaName: 'Персона', personaEmoji: '',
    documentId: 'n1', documentUuid: 'u1', createdAt: 1, updatedAt: 2,
    messages: messages.map((m, i) => ({ ...m, createdAt: i + 1 })),
  } as never);
}

beforeEach(async () => {
  localStorage.clear();
  extractMock.mockReset();
  embedMock.mockReset();
  syncSpy.mockReset();
  vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
  setIndexingConsent(UID, 'granted');
  await seed();
});
afterEach(() => vi.restoreAllMocks());

// Аудит 15.12 (Н-1 Qoder / Н-2 Claude): память, досчитанная после стирания, не пишется.
describe('a54: память разговора после «Удалить все данные ИИ»', () => {
  it('control: without a wipe the extracted memory is saved', async () => {
    extractMock.mockResolvedValue({ ok: true, memories: [{ text: MARK, kind: 'fact' }] });
    embedMock.mockResolvedValue({ ok: true, vectors: [[0.1]] });
    await AIChatMemoryService.extractFromDialogue(DID, messages);
    const db = await getLocalDb(UID);
    expect(await db.count('aiChatMemory')).toBe(1);
  });

  it('memory computed during «Удалить все данные ИИ» does not come back locally or to sync', async () => {
    const embedStarted = deferred();
    const embedRelease = deferred();
    extractMock.mockResolvedValue({ ok: true, memories: [{ text: MARK, kind: 'fact' }] });
    embedMock.mockImplementation(async () => {
      embedStarted.resolve();
      await embedRelease.promise;
      return { ok: true, vectors: [[0.1]] };
    });

    const extraction = AIChatMemoryService.extractFromDialogue(DID, messages);
    await embedStarted.promise;
    await wipeLocalAiData(UID);
    const db = await getLocalDb(UID);
    expect(await db.count('aiDialogues')).toBe(0);
    expect(await db.count('aiChatMemory')).toBe(0);
    syncSpy.mockClear();

    embedRelease.resolve();
    await extraction;

    const after = await db.count('aiChatMemory');
    const memorySyncs = syncSpy.mock.calls.filter(c => c[0] === 'aiChatMemory');
    expect.soft(after, 'memory returned locally after «Удалить все данные ИИ»').toBe(0);
    expect.soft(memorySyncs, 'memory scheduled for cloud upload after wipe').toHaveLength(0);
  });

  it('уборка цитированной заметки посреди извлечения — память по ней не пишется', async () => {
    const cited = [...messages.slice(0, 2), { id: 'm3', role: 'user', content: `Вторая реплика про [#n1] ${MARK}` }];
    const embedStarted = deferred();
    const embedRelease = deferred();
    extractMock.mockResolvedValue({ ok: true, memories: [{ text: MARK, kind: 'fact' }] });
    embedMock.mockImplementation(async () => { embedStarted.resolve(); await embedRelease.promise; return { ok: true, vectors: [[0.1]] }; });
    const extraction = AIChatMemoryService.extractFromDialogue(DID, cited);
    await embedStarted.promise;
    bumpDerivedGeneration(UID, 'n1');   // как purgeNoteDerivatives при скрытии/корзине
    embedRelease.resolve();
    await extraction;
    const db = await getLocalDb(UID);
    expect(await db.count('aiChatMemory')).toBe(0);
  });

  it('план из разбора, досчитанный после «Удалить все данные ИИ», не пишется', async () => {
    const embedStarted = deferred();
    const embedRelease = deferred();
    embedMock.mockImplementation(async () => { embedStarted.resolve(); await embedRelease.promise; return { ok: true, vectors: [[0.1]] }; });
    const guard = derivedWriteGuard(UID, ['n1']);   // берёт разбор до вызова модели
    const run = AICommitmentService.upsertCommitments('n1', [`Позвонить ${MARK}`], '2026-12-15', guard);
    await embedStarted.promise;
    await wipeLocalAiData(UID);
    embedRelease.resolve();
    await run;
    const db = await getLocalDb(UID);
    expect(await db.count('aiCommitments')).toBe(0);
  });

  // Аудит 15.12-2 (Н-3): прод идёт через AISummaryService.save — страж разбора доходит
  // до плана. Мутация: `upsertCommitments(…, dateStr)` без guard в save → красный.
  it('план через save: стирание посреди векторизации плана — план не пишется', async () => {
    const embedStarted = deferred();
    const embedRelease = deferred();
    embedMock.mockImplementation(async () => { embedStarted.resolve(); await embedRelease.promise; return { ok: true, vectors: [[0.1]] }; });
    const db0 = await getLocalDb(UID);
    await db0.put('documents', { ...(await db0.get('documents', 'n1'))!, lastSessionAt: Date.parse('2026-12-10T12:00:00') } as never);
    const guard = derivedWriteGuard(UID, ['n1']);
    const run = AISummaryService.save({ documentId: 'n1', summary: 'синтетика', processedAt: Date.now(), commitments: [`Позвонить ${MARK}`] } as never, guard);
    await embedStarted.promise;
    await wipeLocalAiData(UID);
    embedRelease.resolve();
    await run;
    expect(await (await getLocalDb(UID)).count('aiCommitments')).toBe(0);
  });

  it('контроль: без стирания план пишется', async () => {
    embedMock.mockResolvedValue({ ok: true, vectors: [[0.1]] });
    await AICommitmentService.upsertCommitments('n1', [`Позвонить ${MARK}`], '2026-12-15', derivedWriteGuard(UID, ['n1']));
    const db = await getLocalDb(UID);
    expect(await db.count('aiCommitments')).toBe(1);
  });

  it('стёртый открытый план не возвращается дозаписью вектора', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiCommitments', { id: 'c1', text: `Позвонить ${MARK}`, documentId: 'n1', createdAt: 1, date: '2026-12-14', status: 'open' } as never);
    const embedStarted = deferred();
    const embedRelease = deferred();
    embedMock.mockImplementation(async () => { embedStarted.resolve(); await embedRelease.promise; return { ok: true, vectors: [[0.1]] }; });
    const run = AICommitmentService.upsertCommitments('n1', [`Позвонить ${MARK}`], '2026-12-15', derivedWriteGuard(UID, ['n1']));
    await embedStarted.promise;
    await wipeLocalAiData(UID);
    expect(await db.count('aiCommitments')).toBe(0);
    embedRelease.resolve();
    await run;
    expect(await db.count('aiCommitments')).toBe(0);
  });

  // Ревью 0.11.55: цитата постоянным номером — страж всё равно по локальному (его поднимает уборка).
  it('цитата по uuid: уборка заметки посреди извлечения — память не пишется', async () => {
    const cited = [...messages.slice(0, 2), { id: 'm3', role: 'user', content: `Вторая реплика про [#u1] ${MARK}` }];
    const embedStarted = deferred();
    const embedRelease = deferred();
    extractMock.mockResolvedValue({ ok: true, memories: [{ text: MARK, kind: 'fact' }] });
    embedMock.mockImplementation(async () => { embedStarted.resolve(); await embedRelease.promise; return { ok: true, vectors: [[0.1]] }; });
    const extraction = AIChatMemoryService.extractFromDialogue(DID, cited);
    await embedStarted.promise;
    bumpDerivedGeneration(UID, 'n1');
    embedRelease.resolve();
    await extraction;
    const db = await getLocalDb(UID);
    expect(await db.count('aiChatMemory')).toBe(0);
  });
});
