// Дейлик 05.12, правило «Дни письма»: один показатель — один источник дня
// (`getSessionDates`). Заметка, которую дописывали три дня подряд, — три дня
// письма на каждом экране: серия главного экрана (Н-1), кружки окна «Завершить»
// (Н-1), календарь и список архива (Н-2) — так же, как профиль.
import 'fake-indexeddb/auto';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, renderHook, screen, waitFor, act } from '@testing-library/react';
import { subDays, subYears, format } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '../../storage/localDb';
import { LocalDocumentService } from '../LocalDocumentService';
import { LocalVersionService } from '../LocalVersionService';
import { loadAllSessions } from '../UnifiedSessionLoader';
import { calculateStreak } from '../../utils/utils';
import { LanguageProvider } from '../../../shared/i18n';
import { useLifeLog } from '../../../features/writing/hooks/useLifeLog';
import { useStreak } from '../../../features/writing/hooks/useStreak';
import { useOnThisDayHome } from '../../../features/writing/hooks/useOnThisDayHome';
import { FinishModalStats } from '../../../features/writing/components/FinishModalStats';
import { useArchiveFilters } from '../../../features/archive/hooks/useArchiveFilters';
import { useArchiveGrouping } from '../../../features/archive/hooks/useArchiveGrouping';
import type { ArchiveSession, Session } from '../../../types';

vi.mock('../../../features/writing/components/WpmChart', () => ({ WpmChart: () => null }));

const UID = 'guest_day_source_d05';
const key = (d: Date) => format(d, 'yyyy-MM-dd');
const wrapper = ({ children }: { children: React.ReactNode }) => <LanguageProvider>{children}</LanguageProvider>;

async function seedThreeDayNote() {
  const now = new Date();
  const days = [subDays(now, 2), subDays(now, 1), now];
  const docId = await LocalDocumentService.createDocument(UID, { title: 'три дня', tags: [] });
  let prev = '';
  for (const [i, d] of days.entries()) {
    const content = `${prev} день ${i + 1}`.trim();
    await LocalVersionService.addVersion(UID, docId, {
      content, previousContent: prev, wordCount: (i + 1) * 2, duration: 60, wpm: 10,
      versionNumber: i + 1, sessionStartedAt: d, savedAt: d,
    });
    prev = content;
  }
  const db = await getLocalDb(UID);
  const doc = await db.get('documents', docId);
  await db.put('documents', {
    ...doc!, sessionsCount: 3, firstSessionAt: days[0]!.getTime(), lastSessionAt: now.getTime(), totalWords: 6, totalDuration: 180,
  });
  return { docId, days };
}

async function lifeLogGroups() {
  const log = renderHook(() => useLifeLog(UID, true), { wrapper });
  await waitFor(() => expect(log.result.current.loading).toBe(false));
  // WD-1: группы — журнал, счёт дней — `writingDays`.
  return Object.assign(log.result.current.sessionGroups, { writingDays: log.result.current.writingDays });
}

describe('Дни письма: один источник дня (дейлик 05.12)', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); });

  it('Н-1: серия главного экрана равна серии профиля для заметки, дописанной три дня подряд', async () => {
    await seedThreeDayNote();
    const { sessions } = await loadAllSessions(UID, null);
    const profileStreak = calculateStreak(sessions, new Set());
    expect(profileStreak).toBe(3);

    const groups = await lifeLogGroups();
    const home = renderHook(() => useStreak(groups.writingDays, UID)).result.current;
    expect(home?.days, 'число серии на главном экране').toBe(profileStreak);
  });

  it('Н-1: окно «Завершить» красит все три дня, а не только день последней правки', async () => {
    await seedThreeDayNote();
    const groups = await lifeLogGroups();
    render(
      <FinishModalStats
        animWords={0} animSeconds={0} animWpm={0} sessionSeconds={0} totalPauseSeconds={0} avgWpm={0}
        wpmHistory={[]} streakDays={3} sessionGroups={groups} readingMinutes={0}
        t={k => k} tp={(k, n) => `${n} ${k}`} isMobile={false} statsExpanded setStatsExpanded={() => {}}
      />,
      { wrapper },
    );
    expect(screen.getAllByRole('gridcell', { name: /session written/ })).toHaveLength(3);
  });

  // Подозрение 2: заметку начали два года назад, дописали ровно год назад, правили сегодня.
  // Архивная карточка находит её «год назад» по подходам; главная брала только первую и
  // последнюю даты. Мутация: синтетические first/last вместо подходов — красный.
  it('«В этот день» на главном находит заметку по дню подхода в середине', async () => {
    const now = new Date();
    const days = [subYears(now, 2), subYears(now, 1), now];
    const docId = await LocalDocumentService.createDocument(UID, { title: 'год назад', tags: [] });
    let prev = '';
    for (const [i, d] of days.entries()) {
      const content = `${prev} запись ${i + 1}`.trim();
      await LocalVersionService.addVersion(UID, docId, {
        content, previousContent: prev, wordCount: (i + 1) * 2, duration: 60, wpm: 10, versionNumber: i + 1, sessionStartedAt: d, savedAt: d,
      });
      prev = content;
    }
    const db = await getLocalDb(UID);
    const doc = await db.get('documents', docId);
    await db.put('documents', { ...doc!, firstSessionAt: days[0]!.getTime(), lastSessionAt: now.getTime() });

    const home = renderHook(() => useOnThisDayHome(UID, true), { wrapper });
    await waitFor(() => expect(home.result.current?.id).toBe(docId));
  });

  it('Н-2: выбранный день списка — тот, по которому фильтр нашёл заметку', async () => {
    const { days } = await seedThreeDayNote();
    const { sessions } = await loadAllSessions(UID, null);
    const list = sessions as unknown as ArchiveSession[];
    const first = days[0]!;

    const filters = renderHook(() => useArchiveFilters(list));
    act(() => filters.result.current.setSelectedDate(first));
    expect(filters.result.current.filteredSessions).toHaveLength(1);

    const grouped = renderHook(() => useArchiveGrouping(filters.result.current.filteredSessions, first));
    expect(Object.keys(grouped.result.current.groupedSessions)).toEqual([key(first)]);
  });
});

// Календарь архива: useArchiveData считает дни по тем же загруженным сессиям.
const archiveSessions = vi.hoisted(() => ({ list: [] as Session[] }));
vi.mock('../../../features/archive/hooks/useArchiveSessions', () => ({
  useArchiveSessions: () => ({ activeSessions: archiveSessions.list }),
}));
vi.mock('../../../features/archive/hooks/useArchiveWordCloud', () => ({
  useArchiveWordCloud: () => ({ wordCloud: [], maxCount: 0 }),
}));

describe('Н-2: календарь архива красит каждый день подхода', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); });

  it('клетки трёх дней заняты, слова записаны в свои дни', async () => {
    const { days } = await seedThreeDayNote();
    archiveSessions.list = (await loadAllSessions(UID, null)).sessions;
    const { useArchiveData } = await import('../../../features/archive/hooks/useArchiveData');
    const { result } = renderHook(() => useArchiveData(null, UID, k => k, 'ru'));

    for (const d of days) expect(result.current.sessionsByDate[key(d)], `клетка ${key(d)}`).toBe(1);
    expect(days.map(d => result.current.wordsByDate[key(d)])).toEqual([2, 2, 2]);
  });

  // Ревью 0.11.41: три правки за один день — одна заметка в этот день, а не «3 заметки».
  // Мутация: считать каждую дату getSessionDates без Set — красный.
  it('несколько правок за день — одна заметка в клетке', async () => {
    const now = new Date();
    const docId = await LocalDocumentService.createDocument(UID, { title: 'день', tags: [] });
    let prev = '';
    for (let i = 0; i < 3; i++) {
      const at = new Date(now.getTime() - (3 - i) * 60_000);
      const content = `${prev} правка ${i + 1}`.trim();
      await LocalVersionService.addVersion(UID, docId, {
        content, previousContent: prev, wordCount: (i + 1) * 2, duration: 60, wpm: 10, versionNumber: i + 1, sessionStartedAt: at, savedAt: at,
      });
      prev = content;
    }
    archiveSessions.list = (await loadAllSessions(UID, null)).sessions;
    expect(archiveSessions.list[0]?.sittings).toHaveLength(3);
    const { useArchiveData } = await import('../../../features/archive/hooks/useArchiveData');
    const { result } = renderHook(() => useArchiveData(null, UID, k => k, 'ru'));
    expect(result.current.sessionsByDate[key(now)]).toBe(1);
  });
});
