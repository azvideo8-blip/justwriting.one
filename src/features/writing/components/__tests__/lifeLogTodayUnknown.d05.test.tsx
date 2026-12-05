// Дейлик 05.12, Н-3: «Сегодня N слов · M мин» и серия в журнале не называют
// ноль итогом, пока журнал читается или облако не ответило — «—», как у
// `streakForFinish` (journalKnown, 03.12). Мутация: печатать summary без
// `summaryKnown` — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { LifeLogPanel } from '../LifeLogPanel';

const lifeLog = vi.hoisted(() => ({ loading: false, cloudUnknown: false }));

vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({ useConfirmDialog: () => ({ confirm: async () => true }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ isGuest: false }) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../hooks/useLifeLog', () => ({
  useLifeLog: () => ({
    sessionGroups: [],
    summary: { totalWords: 0, totalMinutes: 0 },
    loading: lifeLog.loading,
    cloudUnknown: lifeLog.cloudUnknown,
    refresh: vi.fn(async () => {}),
    unifiedDocuments: [],
  }),
}));

function summaryCells() {
  render(<LifeLogPanel userId="u1" onContinueSession={vi.fn()} onClose={vi.fn()} activeTab="log" onTabChange={vi.fn()} pinned={false} onTogglePin={vi.fn()} streakDays={0} />);
  return [screen.getByText('lifelog_words'), screen.getByText('lifelog_time'), screen.getByText('home_streak_days')]
    .map(label => label.previousElementSibling!.textContent);
}

describe('журнал: итог дня только по прочитанному', () => {
  beforeEach(() => { cleanup(); lifeLog.loading = false; lifeLog.cloudUnknown = false; });

  it('прочитано целиком — нули это нули', () => {
    expect(summaryCells()).toEqual(['0', '0unit_min', '0']);
  });

  it('журнал ещё читается — «—», а не «0 слов»', () => {
    lifeLog.loading = true;
    expect(summaryCells()).toEqual(['—', '—', '—']);
  });

  it('облако не ответило — «—», а не «0 слов»', () => {
    lifeLog.cloudUnknown = true;
    expect(summaryCells()).toEqual(['—', '—', '—']);
  });
});
