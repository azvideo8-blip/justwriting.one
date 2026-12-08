// WD-1: дни письма из одного загрузчика (разбор 07.12). Три расхождения главного экрана
// (`useLifeLog`) с профилем и архивом (`loadAllSessions`), найденные чтением кода:
//  1) корзина: архив считает серию без корзины, главный и профиль — с ней (владелец 07.12:
//     заметки в корзине в днях письма НЕ считаются);
//  2) склейка: импорт уже выгрузил заметку, а ссылки на облачную копию ещё нет — журнал
//     главного видел её дважды (загрузчик склеивает по uuid);
//  3) подходы не прочитались ни разом, ни по одной — загрузчик молча брал день заметки.
// Все три — красные на коде до WD-1.
import 'fake-indexeddb/auto';
import React, { type ReactNode } from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { subDays, startOfDay } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '../core/storage/localDb';
import { LocalDocumentService } from '../core/services/LocalDocumentService';
import { LocalVersionService } from '../core/services/LocalVersionService';
import { loadAllSessions } from '../core/services/UnifiedSessionLoader';
import { DocumentService } from '../core/services/DocumentService';
import { VersionService } from '../core/services/VersionService';
import { LanguageProvider } from '../shared/i18n';
import { useLifeLog } from '../features/writing/hooks/useLifeLog';
import { useStreak } from '../features/writing/hooks/useStreak';
import { wordsByDay, getSittingTimes } from '../core/utils/writingDays';
import { calculateStreak, getActiveDayKeys } from '../core/utils/utils';
import type { Session, Document } from '../types';
import type { ArchiveSession } from '../shared/types/common';
import type { AppUser } from '../core/auth/types';

const UID = 'guest_wd1';
const wrapper = ({ children }: { children: ReactNode }) => React.createElement(LanguageProvider, null, children);
const today = () => startOfDay(new Date()).toDateString();

async function seedNote(title: string, daysAgo: number, words = 3) {
  const id = await LocalDocumentService.createDocument(UID, { title });
  const at = new Date(subDays(new Date(), daysAgo).setHours(10, 0, 0, 0));
  const content = Array.from({ length: words }, (_, i) => `слово${i}`).join(' ');
  await LocalVersionService.addVersion(UID, id, {
    content, previousContent: '', wordCount: words, duration: 60, wpm: 10, versionNumber: 1, sessionStartedAt: at, savedAt: at,
  });
  const db = await getLocalDb(UID);
  const doc = await db.get('documents', id);
  await db.put('documents', { ...doc!, totalWords: words, sessionsCount: 1, firstSessionAt: at.getTime(), lastSessionAt: at.getTime() });
  return (await db.get('documents', id))!;
}

async function main(signedIn = false) {
  const log = renderHook(() => useLifeLog(UID, !signedIn), { wrapper });
  await waitFor(() => expect(log.result.current.loading).toBe(false));
  const { writingDays, sessionGroups } = log.result.current;
  const streak = renderHook(() => useStreak(writingDays, UID)).result.current?.days ?? null;
  const out = { streak, sessions: writingDays ?? [], listed: sessionGroups.flatMap(g => g.sessions), summary: log.result.current.summary, daysUnknown: log.result.current.daysUnknown };
  log.unmount();
  return out;
}

describe('WD-1: дни письма из одного загрузчика', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); vi.restoreAllMocks(); });

  it('заметка в корзине не считается ни на главном, ни в профиле, ни в архиве', async () => {
    await seedNote('MARKER_WD1_yesterday', 1);
    const trashed = await seedNote('MARKER_WD1_today', 0);
    await LocalDocumentService.trashDocument(trashed.id, Date.now(), UID);

    const all = (await loadAllSessions(UID, null)).sessions as ArchiveSession[];
    const archive = all.filter(s => !s.trashedAt);
    const m = await main();
    expect(calculateStreak(archive, new Set(), UID), 'архив').toBe(1);
    expect(calculateStreak(all as Session[], new Set(), UID), 'профиль').toBe(1);
    expect(m.streak, 'главный').toBe(1);
    expect(getActiveDayKeys(m.sessions).has(today()), 'главный: сегодня не день письма').toBe(false);
    expect(m.summary?.totalWords ?? 0, '«Сегодня»').toBe(0);
    expect(all.flatMap(s => getSittingTimes(s as Session)), 'профиль: ритм часов').toHaveLength(1);
  });

  it('импорт выгружен, ссылки ещё нет — заметка одна, слова дня не удвоены', async () => {
    const local = await seedNote('MARKER_WD1_import', 0, 5);
    const at = new Date(local.lastSessionAt);
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{
      id: local.uuid!, userId: UID, title: 'MARKER_WD1_import', currentVersion: 1, totalWords: 5, totalDuration: 60,
      sessionsCount: 1, firstSessionAt: at, lastSessionAt: at,
    } as Document]);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue([]);
    const user = { uid: UID } as AppUser;
    const profile = (await loadAllSessions(UID, user)).sessions as Session[];
    const m = await main(true);
    expect(m.listed).toHaveLength(profile.length);
    expect(m.summary?.totalWords, '«Сегодня» = профиль').toBe(wordsByDay(profile, d => d.toDateString())[today()] ?? 0);
  });

  it('подходы не прочитались ни разом, ни по одной — профиль и архив «неизвестно»', async () => {
    await seedNote('MARKER_WD1_sittings', 0);
    vi.spyOn(LocalVersionService, 'getAllDocumentSittings').mockRejectedValue(new Error('MARKER_WD1 idb'));
    vi.spyOn(LocalVersionService, 'getDocumentSittings').mockRejectedValue(new Error('MARKER_WD1 idb'));
    expect((await loadAllSessions(UID, null)).daysUnknown).toBe(true);
    expect((await main()).daysUnknown).toBe(true);
  });
});
