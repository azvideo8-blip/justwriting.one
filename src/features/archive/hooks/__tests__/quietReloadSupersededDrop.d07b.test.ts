// Досмотр 0.11.43 (07.12, Н-1): номер тихого чтения (fc3f8680) отбрасывал ответ старого
// чтения, как только начиналось новое, — а новое могло упасть или остаться без повторов:
// пришедшая заметка не появлялась до перезахода. Теперь старый снимок отбрасывается, только
// если уже положен снимок чтения, начатого позже; сбой чтения тоже повторяется.
// Мутации: вернуть `gen !== quietGenRef.current` — первые два красные; снять повтор в
// catch — третий красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '@/features/archive/hooks/useArchiveSessions';
import { emitDomainEvent } from '@/core/events/domainEvents';
import type { ArchiveSession } from '@/features/archive/types';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((sel: (s: { isVaultUnlocked: boolean }) => unknown) => sel({ isVaultUnlocked: false })),
}));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));
const loadAllSessions = vi.hoisted(() => vi.fn());
const loadSessionContent = vi.hoisted(() => vi.fn());
vi.mock('@/core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent }));
vi.mock('@/features/archive/services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('@/features/archive/services/archiveCrud')>()),
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const UID = 'u_audit_0712a';
const note = (id: string): ArchiveSession => ({
  id, userId: UID, content: 'MARKER_DAILY_0712A', duration: 1, wordCount: 1, charCount: 18, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-07T10:00:00Z'), _isLocal: true,
});
type R = { sessions: ArchiveSession[]; cloudLoadFailed: boolean };
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
const ok = (...ids: string[]): R => ({ sessions: ids.map(note), cloudLoadFailed: false });
const cloudFail: R = { sessions: [note('a')], cloudLoadFailed: true };

afterEach(() => { vi.useRealTimers(); loadAllSessions.mockReset(); });

async function mount() {
  loadAllSessions.mockResolvedValueOnce(ok('a'));
  const user = { uid: UID } as never;
  const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
  await waitFor(() => expect(result.current.listState.status).toBe('data'));
  return result;
}

describe('quietGenRef: опоздавшее чтение отброшено, а новое список не положило', () => {
  it('новое чтение бросило — заметка забора 1 не появляется', async () => {
    const result = await mount();
    const slow = deferred<R>();
    loadAllSessions.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error('MARKER_DAILY_0712A idb'));
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b2'] }); });
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
    await act(async () => { slow.resolve(ok('b', 'a')); await slow.promise; });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(result.current.sessions.map(s => s.id)).toContain('b');
  });

  it('повтор цепочки 1 был последним — свежий ответ чтения забора 2 отброшен, своих повторов у него нет', async () => {
    const result = await mount();
    vi.useFakeTimers();
    const e2 = deferred<R>();
    loadAllSessions
      .mockResolvedValueOnce(cloudFail)   // g1: забор 1, облако не ответило → повтор через 5 с
      .mockResolvedValueOnce(cloudFail)   // g2: повтор 1 → ещё повтор через 5 с (последний)
      .mockReturnValueOnce(e2.promise)    // g3: забор 2 ('c'), медленный ответ
      .mockResolvedValueOnce(cloudFail);  // g4: последний повтор цепочки 1 — облако снова мимо, повторов нет
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['c'] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(loadAllSessions).toHaveBeenCalledTimes(5); // mount + g1..g4
    await act(async () => { e2.resolve(ok('c', 'b', 'a')); await e2.promise; });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    // Забор 2 уже за курсором — третьего события про 'c' не будет.
    expect(result.current.sessions.map(s => s.id)).toContain('c');
  });

  it('тихое чтение бросило (IndexedDB) — повтор кладёт пришедшее', async () => {
    const result = await mount();
    vi.useFakeTimers();
    loadAllSessions.mockRejectedValueOnce(new Error('MARKER_DAILY_0712A idb')).mockResolvedValueOnce(ok('b', 'a'));
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(result.current.sessions.map(s => s.id)).toContain('b');
  });
});
