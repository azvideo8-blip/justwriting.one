// Дейлик 07.12, подозрение 7: серия неизвестна (журнал не дочитан) — чип серии скрыт,
// а «серия сохранена заморозкой» показывалась (десктоп и телефон берут признак из
// контекста). Мутация: `streakFreezeUsed = streakView.freezeUsed` без `lifeLogUnknown` — красный.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WritingSessionProvider, useWritingSessionContext } from '../WritingSessionContext';
import type { AnySessionReturn } from '../../hooks/useWritingActions';

const lifeLog = vi.hoisted(() => ({ daysUnknown: false, cloudUnknown: false }));

vi.mock('../../hooks/useLifeLog', () => ({
  useLifeLog: () => ({
    sessionGroups: [], summary: { totalWords: 0, totalMinutes: 0 }, refresh: vi.fn(),
    cloudUnknown: lifeLog.cloudUnknown, daysUnknown: lifeLog.daysUnknown, loading: false,
  }),
}));
vi.mock('../../hooks/useStreak', () => ({ useStreak: () => ({ days: 3, freezeUsed: true }) }));
vi.mock('../../hooks/useSessionFlow', () => ({ useSessionFlow: () => ({}) }));
vi.mock('../../hooks/useWritingActions', () => ({ useWritingActions: () => ({}) }));
vi.mock('../../hooks/useWritingKeyboard', () => ({ useWritingKeyboard: () => {} }));
vi.mock('../../../../core/settings/WritingSettingsContext', () => ({ useWritingSettings: () => ({ setStatus: vi.fn(), setLifeLogVisible: vi.fn(), setLifeLogTab: vi.fn() }) }));
vi.mock('../../../../core/settings/SettingsContext', () => ({ useSettings: () => ({ settings: {} }) }));
vi.mock('../../../../shared/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => 'desktop' }));
vi.mock('../../../../core/services/SyncService', () => ({ SyncService: { syncPending: vi.fn(async () => {}) } }));

function freezeShown() {
  let seen: { streakKnown: boolean; streakFreezeUsed: boolean } | null = null;
  const Probe = () => { const c = useWritingSessionContext(); seen = { streakKnown: c.streakKnown, streakFreezeUsed: c.streakFreezeUsed }; return null; };
  const session = { isGuest: false, userId: 'u1', status: 'idle' } as unknown as AnySessionReturn;
  render(<MemoryRouter><WritingSessionProvider session={session} profile={null} user={null}><Probe /></WritingSessionProvider></MemoryRouter>);
  return seen!;
}

describe('«серия сохранена заморозкой» — только при известной серии', () => {
  beforeEach(() => { lifeLog.daysUnknown = false; lifeLog.cloudUnknown = false; });

  it('журнал прочитан — надпись есть', () => {
    expect(freezeShown()).toEqual({ streakKnown: true, streakFreezeUsed: true });
  });

  it('подходы не прочитались — серии нет, и надписи нет', () => {
    lifeLog.daysUnknown = true;
    expect(freezeShown()).toEqual({ streakKnown: false, streakFreezeUsed: false });
  });

  it('облако не ответило — серии нет, и надписи нет', () => {
    lifeLog.cloudUnknown = true;
    expect(freezeShown()).toEqual({ streakKnown: false, streakFreezeUsed: false });
  });
});
