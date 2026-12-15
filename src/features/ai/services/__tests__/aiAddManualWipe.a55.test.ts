// Аудит 15.12-2 (Qoder Н-1): «Не то» в чате пишет память после векторизации — стирание
// за это время её не возвращает. Мутация: снять `if (!guard.current()) return false` → красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const UID = 'MARKER_AUD_055_USER';
const MARK = 'MARKER_AUD_055_MEM';

const { embedMock, syncSpy } = vi.hoisted(() => ({
  embedMock: vi.fn(),
  syncSpy: vi.fn(),
}));

vi.mock('@/features/ai/services/AIService', () => ({
  AIService: {
    extractChatMemory: vi.fn(),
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  embedMock.mockReset();
  syncSpy.mockReset();
  vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid: UID, email: 'audit@example.test' } as never);
  setIndexingConsent(UID, 'granted');
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiDialogues', 'aiChatMemory', 'aiProfileFacets'] as const) await db.clear(s);
});
afterEach(() => vi.restoreAllMocks());

describe('audit 0.11.55: addManual waits for embed then writes without guard', () => {
  it('memory added via 👍/👎 embed in flight after «Удалить все данные ИИ» does not come back', async () => {
    const started = deferred();
    const release = deferred();
    embedMock.mockImplementation(async () => { started.resolve(); await release.promise; return { ok: true, vectors: [[0.1]] }; });
    const run = AIChatMemoryService.addManual('preference', MARK);
    await started.promise;
    await wipeLocalAiData(UID);
    const db = await getLocalDb(UID);
    expect(await db.count('aiChatMemory')).toBe(0);
    syncSpy.mockClear();
    release.resolve();
    await run;
    const left = await db.count('aiChatMemory');
    expect.soft(left, 'memory came back after wipe').toBe(0);
    expect.soft(syncSpy.mock.calls.filter(c => c[0] === 'aiChatMemory'), 'memory scheduled after wipe').toHaveLength(0);
  });
});
