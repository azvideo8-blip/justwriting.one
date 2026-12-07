// Дейлик 07.12 Н-1 (регресс 0.11.42): два тихих перечитывания перекрылись — старое (медленное) кладёт
// свой снимок ПОСЛЕ свежего. До 0.11.42 это ловила сверка `latestRef.sessions !== before`;
// теперь сверяется только счётчик своих действий, а setSessions тихого чтения в него не входит.
// Мутация: снять проверку `gen !== quietGenRef.current` — оба красные.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '../useArchiveSessions';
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

const UID = 'u_d07';
const note = (id: string): ArchiveSession => ({
  id, userId: UID, content: 'MARKER_D07_0712', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-07T10:00:00Z'), _isLocal: true,
});
type R = { sessions: ArchiveSession[]; cloudLoadFailed: boolean };
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

describe('дейлик 07.12: перекрытие тихих перечитываний', () => {
  it('старый снимок не затирает свежий — заметка второго забора остаётся в списке', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('a')], cloudLoadFailed: false });
    const user = { uid: UID } as never;
    const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(result.current.listState.status).toBe('data'));

    const slow = deferred<R>();
    const fast = deferred<R>();
    loadAllSessions.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    // Забор 1 применил 'b' — тихое чтение 1 (медленное облако).
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    // Забор 2 применил 'c' — тихое чтение 2.
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['c'] }); });
    await act(async () => { fast.resolve({ sessions: [note('c'), note('b'), note('a')], cloudLoadFailed: false }); await fast.promise; });
    expect(result.current.sessions.map(s => s.id)).toContain('c');
    // Чтение 1 прочитало базу до применения 'c' и отвечает последним.
    await act(async () => { slow.resolve({ sessions: [note('b'), note('a')], cloudLoadFailed: false }); await slow.promise; });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    // Третьего забора не будет ('c' уже за курсором).
    expect(result.current.sessions.map(s => s.id)).toContain('c');
  });

  it('правка с другого устройства (теги) не откатывается на экране старым снимком', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('a')], cloudLoadFailed: false });
    const user = { uid: UID } as never;
    const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(result.current.listState.status).toBe('data'));

    const slow = deferred<R>();
    const fast = deferred<R>();
    loadAllSessions.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['a'] }); });
    const aTagged = { ...note('a'), tags: ['MARKER_D07_TAG_REMOTE'] };
    await act(async () => { fast.resolve({ sessions: [note('b'), aTagged], cloudLoadFailed: false }); await fast.promise; });
    await act(async () => { slow.resolve({ sessions: [note('b'), note('a')], cloudLoadFailed: false }); await slow.promise; });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    // Тег, пришедший с телефона, на экране. Иначе следующее изменение тегов из архива
    // (handleTagsChange → updateArchiveField пишет массив целиком) снимет его и в базе.
    expect(result.current.sessions.find(s => s.id === 'a')?.tags).toContain('MARKER_D07_TAG_REMOTE');
  });
});

