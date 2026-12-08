// WD-1: архив — подходы не прочитались (ни разом, ни по одной). Список полный, облако не
// виновато: своя плашка, без «облако недоступно»; серии нет — как на главном и в профиле.
// Мутации: (1) daysUnknown не класть в состояние — красный «своя плашка»;
// (2) streakOf без daysKnown — красные «серии нет». Плитку при null держит тип (tsc).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { emitDomainEvent } from '../../../../core/events/domainEvents';
import { useArchiveSessions } from '../useArchiveSessions';
import type { ArchiveSession } from '../../types';

vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((selector: (s: { isVaultUnlocked: boolean }) => unknown) => selector({ isVaultUnlocked: false })),
}));
vi.mock('../useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));
const loadAllSessions = vi.hoisted(() => vi.fn());
const loadSessionsByIds = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent: vi.fn(), loadSessionsByIds }));
vi.mock('../../services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('../../services/archiveCrud')>()),
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const today = new Date();
const note: ArchiveSession = {
  id: 'n1', userId: 'u_wd1', content: 'синтетика', duration: 60, wordCount: 3, charCount: 9, wpm: 1,
  title: 'n1', tags: [], createdAt: today, sessionStartTime: today.getTime(), _isLocal: true,
};

async function read(answer: { cloudLoadFailed: boolean; daysUnknown: boolean }) {
  loadAllSessions.mockResolvedValueOnce({ sessions: [note], ...answer });
  const { result } = renderHook(() => useArchiveSessions(null, 'u_wd1', k => k));
  await waitFor(() => expect(result.current.listState.status).not.toBe('loading'));
  return result.current;
}

describe('WD-1: архив, когда дни письма неизвестны', () => {
  beforeEach(() => { loadAllSessions.mockReset(); });

  it('подходы не прочитались — своя плашка, список полный, серии нет', async () => {
    const r = await read({ cloudLoadFailed: false, daysUnknown: true });
    expect(r.daysUnknown, 'своя плашка').toBe(true);
    expect(r.listState.status, 'облако не обвиняется').toBe('data');
    expect(r.streakOf([note]), 'серии нет').toBeNull();
  });

  it('облако не ответило — серии нет, плашка облака', async () => {
    const r = await read({ cloudLoadFailed: true, daysUnknown: false });
    expect(r.daysUnknown).toBe(false);
    expect(r.listState.status).toBe('partial');
    expect(r.streakOf([note]), 'серии нет').toBeNull();
  });

  it('КОНТРОЛЬ: прочитано целиком — серия посчитана', async () => {
    const r = await read({ cloudLoadFailed: false, daysUnknown: false });
    expect(r.daysUnknown).toBe(false);
    expect(r.streakOf([note])).toBe(1);
  });

  // Ревью 0.11.45: обновление строк (забор, возврат во вкладку) — подходы не прочитались:
  // плашка и без серии, как при полном чтении. Мутация: не класть found.daysUnknown — красный.
  it('обновление строк не прочитало подходы — плашка, серии нет', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [note], cloudLoadFailed: false, daysUnknown: false });
    loadSessionsByIds.mockResolvedValueOnce({ rows: [note], matched: new Set([note.id]), daysUnknown: true });
    const { result } = renderHook(() => useArchiveSessions(null, 'u_wd1', k => k));
    await waitFor(() => expect(result.current.listState.status).toBe('data'));
    expect(result.current.daysUnknown).toBe(false);
    act(() => emitDomainEvent({ type: 'sync.notesPulled', userId: 'u_wd1', ids: [note.id] }));
    await waitFor(() => expect(result.current.daysUnknown).toBe(true));
    expect(result.current.streakOf([note])).toBeNull();
  });
});
