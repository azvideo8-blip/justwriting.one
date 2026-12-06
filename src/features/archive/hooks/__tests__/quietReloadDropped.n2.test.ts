// Аудит 06.12, Н-2 (A39-1): тихое перечитывание по `sync.notesPulled` отбрасывается,
// если список сменился за время чтения (тут — догрузка текста безымянной облачной
// заметки), и больше не повторяется: следующий забор этих uuid уже не принесёт.
// Пришедшая с другого устройства заметка не появлялась в открытом архиве.
// Мутации (каждая — красный): догрузку считать своим действием (setSessions →
// editSessions в hydrateUntitledCloud); убрать повтор (`retry(0)` → `return`).
import { describe, it, expect, vi } from 'vitest';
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

const UID = 'u_a39';
const note = (id: string, extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id, userId: UID, content: 'MARKER_DAILY_A39', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-06T10:00:00Z'), _isLocal: true, ...extra,
});
const cloudOnly = () => note('c', { title: '', content: '', _isLocal: false, _hasCloudCopy: true, _contentNotLoaded: true });
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }

describe('A39-1: пришедшее не теряется, если тихое чтение совпало с догрузкой', () => {
  it('забор во время догрузки безымянной облачной — новая заметка в итоге в списке', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [cloudOnly(), note('a')], cloudLoadFailed: false });
    const hydrate = deferred<Partial<ArchiveSession>>();
    loadSessionContent.mockReturnValueOnce(hydrate.promise); // догрузка идёт (сеть)
    const user = { uid: UID } as never;
    const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(result.current.listState.status).toBe('data'));

    const slow = deferred<{ sessions: ArchiveSession[]; cloudLoadFailed: boolean }>();
    loadAllSessions.mockReturnValueOnce(slow.promise);
    // Забор применил заметку 'b' с другого устройства.
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    // Догрузка закончилась, пока шло тихое чтение.
    await act(async () => { hydrate.resolve({ content: 'MARKER_DAILY_A39 облако', _contentNotLoaded: false }); await hydrate.promise; });
    await act(async () => { slow.resolve({ sessions: [note('b'), cloudOnly(), note('a')], cloudLoadFailed: false }); await slow.promise; });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    // Других заборов не будет (uuid 'b' уже за курсором) — список должен её показать.
    expect(result.current.sessions.map(s => s.id)).toContain('b');
  });
});
