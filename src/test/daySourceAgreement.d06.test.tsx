// Ворота поведения «дни письма сходятся на всех экранах» (аудит 06.12, корень Н-1/Н-3).
// `daySourceGate.d05` смотрит, КАК код читает дату, и не видит, КУДА она течёт: дата
// места строки журнала (день последней правки) ушла в «+1» окна «Завершить» и в
// «Сегодня N слов» — ворота синтаксиса были зелёными. Здесь один архив идёт через
// настоящие входы главного экрана (useLifeLog → группы, «Сегодня», серия, «+1») и
// профиля/архива (loadAllSessions), и все показания обязаны совпасть.
// Мутации (каждая — красный): «+1» по датам групп (`streakForFinish`); «Сегодня» по
// `lastSessionAt` (`computeDailySummary`); снять подходы в `useLifeLog`; сбой чтения
// подходов без `daysUnknown`; (07.12) облачная заметка вошедшего без подходов из
// версий в `loadAllSessions`; сбой версий без `daysUnknown` у загрузчика.
import 'fake-indexeddb/auto';
import React, { type ReactNode } from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { subDays, startOfDay } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '../core/storage/localDb';
import { LocalDocumentService } from '../core/services/LocalDocumentService';
import { LocalVersionService } from '../core/services/LocalVersionService';
import { loadAllSessions } from '../core/services/UnifiedSessionLoader';
import { LanguageProvider } from '../shared/i18n';
import { useLifeLog } from '../features/writing/hooks/useLifeLog';
import { useStreak } from '../features/writing/hooks/useStreak';
import { streakForFinish } from '../features/writing/contexts/WritingSessionContext';
import { wordsByDay } from '../core/utils/writingDays';
import { calculateStreak, getActiveDayKeys } from '../core/utils/utils';
import type { Session, Document, Version } from '../types';
import type { AppUser } from '../core/auth/types';
import { DocumentService } from '../core/services/DocumentService';
import { VersionService } from '../core/services/VersionService';

const UID = 'guest_d06_agreement';
const wrapper = ({ children }: { children: ReactNode }) => React.createElement(LanguageProvider, null, children);
const todayKey = () => startOfDay(new Date()).toDateString();

interface NoteSpec { daysAgo: number[]; movedToDaysAgo?: number }

/** Заметка: подход на каждый день из `daysAgo` (по возрастанию времени), перенос даты — как archiveCrud.updateDate. */
async function seedNote(i: number, spec: NoteSpec) {
  const docId = await LocalDocumentService.createDocument(UID, { title: `MARKER_D06_${i}`, tags: [] });
  let prev = '';
  const order = [...spec.daysAgo].sort((a, b) => b - a);
  for (const [n, ago] of order.entries()) {
    const at = new Date(subDays(new Date(), ago).setHours(10, n, 0, 0));
    const content = `${prev} слово${n} ещё`.trim();
    await LocalVersionService.addVersion(UID, docId, {
      content, previousContent: prev, wordCount: content.split(' ').length, duration: 60, wpm: 10,
      versionNumber: n + 1, sessionStartedAt: at, savedAt: at,
    });
    prev = content;
  }
  if (spec.movedToDaysAgo !== undefined) {
    const moved = new Date(subDays(new Date(), spec.movedToDaysAgo).setHours(12, 0, 0, 0)).getTime();
    const db = await getLocalDb(UID);
    const doc = await db.get('documents', docId);
    await db.put('documents', { ...doc!, firstSessionAt: Math.min(doc!.firstSessionAt, moved), lastSessionAt: moved });
  }
}

async function readAll(signedIn = false) {
  const log = renderHook(() => useLifeLog(UID, !signedIn), { wrapper });
  await waitFor(() => expect(log.result.current.loading).toBe(false));
  const { sessionGroups, writingDays, summary, cloudUnknown, daysUnknown } = log.result.current;
  // WD-1: счёт главного — `writingDays` (`null` — журнал не прочитан целиком).
  const mainSessions = writingDays ?? [];
  const streak = renderHook(() => useStreak(writingDays, UID)).result.current?.days ?? null;
  const user = signedIn ? ({ uid: UID } as AppUser) : null;
  const profile = (await loadAllSessions(UID, user)).sessions as Session[];
  log.unmount();
  return { sessionGroups, writingDays, summary, cloudUnknown, daysUnknown, mainSessions, streak, profile };
}

function assertAgreement(r: Awaited<ReturnType<typeof readAll>>, label: string) {
  const today = todayKey();
  const pastOrToday = (set: Set<string>) => [...set].filter(k => new Date(k) <= new Date()).sort();
  // Главный экран и профиль/архив видят одни и те же дни письма.
  expect(pastOrToday(getActiveDayKeys(r.mainSessions)), `${label}: дни главного = дни профиля/архива`)
    .toEqual(pastOrToday(getActiveDayKeys(r.profile)));
  // «Сегодня N слов» = столбик «сегодня» панели = день тепловой карты профиля.
  const bar = wordsByDay(r.mainSessions, d => d.toDateString())[today] ?? 0;
  expect(r.summary?.totalWords, `${label}: «Сегодня» = столбик`).toBe(bar);
  expect(bar, `${label}: столбик = профиль`).toBe(wordsByDay(r.profile, d => d.toDateString())[today] ?? 0);
  // Серия главного = серия профиля.
  expect(r.streak, `${label}: серия главного = профиля`).toBe(calculateStreak(r.profile, new Set(), UID));
  // «+1» окна «Завершить»: только если сегодня ещё не день письма.
  const wroteToday = getActiveDayKeys(r.profile).has(today);
  expect(streakForFinish(r.streak, r.writingDays, true, true), `${label}: «+1» «Завершить»`)
    .toBe(wroteToday ? r.streak : r.streak! + 1);
}

/** Детерминированный ГПСЧ (mulberry32): без новой зависимости, зерно в сообщении. */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('ворота поведения: дни письма сходятся на главном, в архиве и профиле', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); vi.restoreAllMocks(); });

  it('трудные случаи: перенос даты, подходы в разные дни, две правки за день', async () => {
    await seedNote(0, { daysAgo: [0], movedToDaysAgo: 1 });        // сегодняшняя, перенесена на вчера (Н-1)
    await seedNote(1, { daysAgo: [3, 2, 1] });                      // дневник в одной заметке
    await seedNote(2, { daysAgo: [0, 0] });                         // две правки сегодня
    await seedNote(3, { daysAgo: [5], movedToDaysAgo: 4 });         // старая, перенесена
    assertAgreement(await readAll(), 'трудные случаи');
  });

  it('случайные архивы (зерно в метке)', async () => {
    for (const seed of [1, 7, 42, 2026, 1206]) {
      await clearAllLocalStores(UID);
      const r = rng(seed);
      const notes = 1 + Math.floor(r() * 5);
      for (let i = 0; i < notes; i++) {
        const sittings = 1 + Math.floor(r() * 4);
        const daysAgo = Array.from({ length: sittings }, () => Math.floor(r() * 6));
        const moved = r() < 0.4 ? Math.floor(r() * 6) : undefined;
        await seedNote(i, { daysAgo, ...(moved !== undefined ? { movedToDaysAgo: moved } : {}) });
      }
      assertAgreement(await readAll(), `зерно ${seed}`);
    }
  });

  // Дейлик 07.12, подозрение 3: ворота гонялись только гостем — облачные заметки без
  // локальной копии (запись с другого устройства) и сегодняшние версии из облака
  // (`useLifeLog`) не проверялись. Вошедший: локальные + облачные, одна сегодняшняя.
  it('вошедший: облачные заметки без локальной копии сходятся с профилем', async () => {
    await seedNote(0, { daysAgo: [2, 0] });
    const at = (ago: number, h = 9) => new Date(subDays(new Date(), ago).setHours(h, 0, 0, 0));
    const cloud = (id: string, ago: number, words: number): Document => ({
      id, userId: UID, title: `MARKER_D06_${id}`, currentVersion: 2, totalWords: words, totalDuration: 120,
      sessionsCount: 2, firstSessionAt: at(ago + 3), lastSessionAt: at(ago),
    });
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([cloud('c_today', 0, 900), cloud('c_old', 3, 400)]);
    vi.spyOn(VersionService, 'getVersions').mockImplementation(async (_uid, docId) => (docId === 'c_today'
      ? [{ id: 'v1', documentId: docId, version: 1, wordsAdded: 850, wordCount: 850, duration: 60, savedAt: at(3) },
         { id: 'v2', documentId: docId, version: 2, wordsAdded: 50, wordCount: 900, duration: 60, savedAt: at(0) }]
      : []) as unknown as Version[]);
    const r = await readAll(true);
    expect(r.cloudUnknown).toBe(false);
    expect(r.daysUnknown).toBe(false);
    assertAgreement(r, 'вошедший');
  });

  it('вошедший: версии сегодняшней облачной заметки не прочитались — оба входа «неизвестно»', async () => {
    const now = new Date();
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{
      id: 'c_today', userId: UID, title: 'MARKER_D06_c', currentVersion: 1, totalWords: 900, totalDuration: 60,
      sessionsCount: 1, firstSessionAt: now, lastSessionAt: now,
    }]);
    vi.spyOn(VersionService, 'getVersions').mockRejectedValue(new Error('MARKER_D06 versions'));
    const r = await readAll(true);
    expect(r.daysUnknown, 'журнал главного').toBe(true);
    expect((await loadAllSessions(UID, { uid: UID } as AppUser)).daysUnknown, 'профиль/архив').toBe(true);
  });

  it('подходы не прочитались — журнал «неизвестно», а не серия по дню заметки', async () => {
    await seedNote(0, { daysAgo: [2, 1, 0] });
    // WD-1: журнал читает загрузчик профиля — при сбое общего чтения он берёт подходы
    // по одной заметке; «неизвестно» — когда не ответило и то, и другое.
    vi.spyOn(LocalVersionService, 'getAllDocumentSittings').mockRejectedValue(new Error('MARKER_D06 idb'));
    vi.spyOn(LocalVersionService, 'getDocumentSittings').mockRejectedValue(new Error('MARKER_D06 idb'));
    const r = await readAll();
    expect(r.daysUnknown).toBe(true);
    expect(r.cloudUnknown, 'локальный сбой облако не обвиняет').toBe(false);
    expect(streakForFinish(r.streak, r.writingDays, true, true), 'без «+1» при неизвестном журнале').toBe(r.streak);
  });
});
