// Дейлик 07.12, подозрения 1 и 4: событие забора живёт во вкладке, где забор применил
// заметки, — открытый архив в другой вкладке о нём не узнавал; после долгого сбоя облака
// повторы кончались. Возврат во вкладку после отсутствия ≥ 30 с перечитывает тихо.
// Мутации: снять слушатель visibilitychange — первый красный; снять порог — второй красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '../useArchiveSessions';
import type { ArchiveSession } from '@/features/archive/types';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((sel: (s: { isVaultUnlocked: boolean }) => unknown) => sel({ isVaultUnlocked: false })),
}));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));
const loadAllSessions = vi.hoisted(() => vi.fn());
vi.mock('@/core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent: vi.fn() }));
vi.mock('@/features/archive/services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('@/features/archive/services/archiveCrud')>()),
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const UID = 'u_d07_return';
const note = (id: string): ArchiveSession => ({
  id, userId: UID, content: 'MARKER_D07_RETURN', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-07T10:00:00Z'), _isLocal: true,
});

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisibility = (v: DocumentVisibilityState) => { visibility = v; document.dispatchEvent(new Event('visibilitychange')); };

async function openArchive() {
  loadAllSessions.mockReset();
  loadAllSessions.mockResolvedValue({ sessions: [note('a')], cloudLoadFailed: false });
  const user = { uid: UID } as never;
  const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
  await waitFor(() => expect(result.current.listState.status).toBe('data'));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  loadAllSessions.mockResolvedValue({ sessions: [note('b'), note('a')], cloudLoadFailed: false });
  return { result, calls: loadAllSessions.mock.calls.length };
}

describe('архив перечитывается при возврате во вкладку', () => {
  afterEach(() => { vi.restoreAllMocks(); visibility = 'visible'; });

  it('отсутствие дольше 30 с — заметка, пришедшая в другой вкладке, появляется', async () => {
    const { result } = await openArchive();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    act(() => setVisibility('hidden'));
    now.mockReturnValue(1_000_000 + 60_000);
    await act(async () => { setVisibility('visible'); });
    await waitFor(() => expect(result.current.sessions.map(s => s.id)).toContain('b'));
  });

  it('короткое переключение — архив не перечитывается', async () => {
    const { calls } = await openArchive();
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    act(() => setVisibility('hidden'));
    now.mockReturnValue(2_000_000 + 5_000);
    await act(async () => { setVisibility('visible'); });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(loadAllSessions).toHaveBeenCalledTimes(calls);
  });
});
