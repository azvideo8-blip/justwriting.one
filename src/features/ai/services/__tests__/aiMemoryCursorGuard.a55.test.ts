// Аудит 15.12-2 (Qoder Н-3): отказ стража не двигает курсор извлечения — окно уходит
// модели ещё раз. Мутация: проверка стража снова после записи курсора → красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const UID = 'MARKER_AUD_055_CURSOR_USER';
const DID = 'd_cursor';
const MARK = 'MARKER_AUD_055_CURSOR';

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
import { AIChatMemoryService } from '@/features/ai/services/AIChatMemoryService';
import { bumpDerivedGeneration } from '@/core/ai/derivedGeneration';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

// 6 пар реплик: 6 реплик человека, каждая со своим маркером.
const messages = Array.from({ length: 6 }, (_, i) => ([
  { id: `u${i}`, role: 'user', content: `Реплика номер ${i + 1} достаточно длинная ${MARK} [#n1]` },
  { id: `a${i}`, role: 'assistant', content: 'ответ' },
])).flat();

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  extractMock.mockReset();
  embedMock.mockReset();
  syncSpy.mockReset();
  vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
  setIndexingConsent(UID, 'granted');
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiDialogues', 'aiChatMemory'] as const) await db.clear(s);
  await db.put('documents', { id: 'n1', uuid: 'u1', title: 'Заметка', currentVersion: 1, tags: [] } as never);
  await db.put('aiDialogues', {
    id: DID, title: 'Разговор', personaId: 'p1', personaName: 'Персона', personaEmoji: '',
    documentId: 'n1', documentUuid: 'u1', createdAt: 1, updatedAt: 2,
    messages: messages.map((m, i) => ({ ...m, createdAt: i + 1 })),
  } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('audit 0.11.55: cursor advances before guard abort — memory never re-extracted', () => {
  it('guard abort mid-extraction leaves cursor advanced, so the same window is never sent again', async () => {
    extractMock.mockResolvedValue({ ok: true, memories: [{ text: MARK, kind: 'fact' }] });
    const started = deferred();
    const release = deferred();
    embedMock.mockImplementationOnce(async () => { started.resolve(); await release.promise; return { ok: true, vectors: [[0.1]] }; });

    const first = AIChatMemoryService.extractFromDialogue(DID, messages);
    await started.promise;
    bumpDerivedGeneration(UID, 'n1');   // «Удалить разбор» / скрытие цитированной заметки
    release.resolve();
    await first;

    const db = await getLocalDb(UID);
    const head = await db.get('aiDialogues', DID);

    // Вторая попытка: что уйдёт модели?
    embedMock.mockResolvedValue({ ok: true, vectors: [[0.1]] });
    extractMock.mockClear();
    await AIChatMemoryService.extractFromDialogue(DID, messages);
    const sent = extractMock.mock.calls[0]?.[0] as { messages: Array<{ content: string }> } | undefined;
    const texts = sent?.messages.map(m => m.content) ?? [];
    expect(texts.some(t => t.includes('номер 1')), 'aborted window is re-sent on next extraction').toBe(true);
    expect(head?.lastExtractedMessageId, 'cursor advanced before aborted memory write').toBeUndefined();
    expect(await db.count('aiChatMemory'), 'memory of the window written on retry').toBe(1);
  });

  // Ревью 0.11.56: удалённый за время вызова модели разговор — векторы памяти не считаются.
  // Мутация: снять проверку `before` → красный.
  it('dialogue deleted during the model call: no embed calls, no memory', async () => {
    extractMock.mockImplementation(async () => {
      const db = await getLocalDb(UID);
      await db.put('aiDialogues', { ...(await db.get('aiDialogues', DID))!, deletedAt: Date.now() });
      return { ok: true, memories: [{ text: MARK, kind: 'fact' }] };
    });
    embedMock.mockResolvedValue({ ok: true, vectors: [[0.1]] });
    await AIChatMemoryService.extractFromDialogue(DID, messages);
    expect(embedMock).not.toHaveBeenCalled();
    expect(await (await getLocalDb(UID)).count('aiChatMemory')).toBe(0);
  });
});
