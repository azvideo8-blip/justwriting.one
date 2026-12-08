// Дейлик 08.12 Н-3 (соседний вход): профиль тратил заморозку месяца до проверки `partial` —
// облако не ответило или подходы не прочитались, пропуск мог быть мнимым, а заморозка
// записывалась навсегда. Неполный ответ заморозку не тратит.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { subDays } from 'date-fns';
import type { Session } from '@/types';

const load = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('@/core/services/UnifiedSessionLoader', () => ({ loadAllSessions: vi.fn(async () => load.result) }));
vi.mock('@/core/utils/streakFreeze', async (orig) => ({
  ...(await orig<object>()),
  syncStreakFreezesWithCloud: vi.fn(async () => {}),
}));
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { useProfileStats } from '@/features/profile/hooks/useProfileStats';
import { getFrozenDates } from '@/core/utils/streakFreeze';

const UID = 'u-partial-n3';
const note = (id: string, daysAgo: number): Session => {
  const at = new Date(subDays(new Date(), daysAgo).setHours(10, 0, 0, 0));
  return { id, userId: UID, content: '', duration: 60, wordCount: 3, charCount: 0, wpm: 3, title: id, tags: [], createdAt: at, sessionStartTime: at.getTime(), sittings: [{ savedAt: at.getTime(), sessionStartedAt: at.getTime() }] } as unknown as Session;
};
// Сегодня и позавчера: вчера — пропуск, который полный ответ закрыл бы заморозкой.
const sessions = [note('MARKER_DAILY_0812_T', 0), note('MARKER_DAILY_0812_2', 2)];
const user = { uid: UID, email: 'synthetic@example.com' } as never;

describe('профиль: неполный ответ не тратит заморозку', () => {
  beforeEach(() => { localStorage.clear(); });

  it('облако не прочиталось — заморозка не записана', async () => {
    load.result = { sessions, cloudLoadFailed: true, daysUnknown: false };
    const { result } = renderHook(() => useProfileStats(UID, user));
    await waitFor(() => expect(result.current.status).not.toBe('loading'));
    expect([...getFrozenDates(UID)]).toEqual([]);
  });

  it('полный ответ — пропуск закрыт заморозкой (контроль)', async () => {
    load.result = { sessions, cloudLoadFailed: false, daysUnknown: false };
    const { result } = renderHook(() => useProfileStats(`${UID}-full`, { uid: `${UID}-full` } as never));
    await waitFor(() => expect(result.current.status).not.toBe('loading'));
    expect([...getFrozenDates(`${UID}-full`)]).toHaveLength(1);
  });
});
