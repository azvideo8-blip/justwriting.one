// Дейлик 07.12, подозрение 2: при сбое чтения подходов/версий (`daysUnknown`) итог
// «Сегодня» — «—», а столбик «сегодня» рисовал объём всей заметки. Мутация: брать
// `byDay` без `daysKnown` — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { LifeLogPanel } from '../LifeLogPanel';

const lifeLog = vi.hoisted(() => ({ daysUnknown: false, loading: false }));

vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: async () => true }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ isGuest: false }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../hooks/useLifeLog', () => ({
  useLifeLog: () => ({
    sessionGroups: [{ label: 'g', date: new Date(), sessions: [{ id: 'n1', title: 'Синтетика', content: 'x', wordCount: 5000, duration: 60, sessionStartTime: Date.now(), createdAt: Date.now() }] }],
    summary: { totalWords: 5000, totalMinutes: 1 },
    loading: lifeLog.loading,
    cloudUnknown: false,
    daysUnknown: lifeLog.daysUnknown,
    refresh: vi.fn(async () => {}),
    unifiedDocuments: [],
  }),
}));

function todayBarHeight() {
  render(<LifeLogPanel userId="u1" onContinueSession={vi.fn()} onClose={vi.fn()} activeTab="log" onTabChange={vi.fn()} pinned={false} onTogglePin={vi.fn()} streakDays={0} />);
  const bars = screen.getByTestId('lifelog-week-bars').children;
  return (bars[bars.length - 1]!.firstElementChild as HTMLElement).style.height;
}

describe('столбики «7 дней» — только по прочитанному', () => {
  beforeEach(() => { cleanup(); lifeLog.daysUnknown = false; lifeLog.loading = false; });

  it('прочитано — столбик «сегодня» высокий', () => {
    expect(todayBarHeight()).toBe('28px');
  });

  it('подходы/версии не прочитались — столбик плоский, как «—» в итоге', () => {
    lifeLog.daysUnknown = true;
    expect(todayBarHeight()).toBe('3px');
  });

  // Ревью 0.11.44: перечитывание после сохранения (loading) не роняет столбики.
  // Мутация: столбики по `summaryKnown` (с `loading`) — красный.
  it('журнал перечитывается — прежние столбики на месте', () => {
    lifeLog.loading = true;
    expect(todayBarHeight()).toBe('28px');
  });
});
