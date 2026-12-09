// Дейлик 09.12 Н-3 (A45): день только из корзины — серия одна на всех экранах.
// Правило 0.11.45 (trashOnlyDays: такой день рвёт серию) снято по слову владельца 09.12 —
// день из корзины закрывается заморозкой, как пустой. Архив считает по activeSessions
// (useArchiveData.ts:23), лучшая серия — calculateBestStreak: все четыре входа сходятся.
import 'fake-indexeddb/auto';
import React, { type ReactNode } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { subDays } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { LocalVersionService } from '@/core/services/LocalVersionService';
import { loadAllSessions } from '@/core/services/UnifiedSessionLoader';
import { LanguageProvider } from '@/shared/i18n';
import { useLifeLog } from '@/features/writing/hooks/useLifeLog';
import { useStreak } from '@/features/writing/hooks/useStreak';
import { calculateStreak, calculateBestStreak } from '@/core/utils/utils';
import type { Session } from '@/types';
import type { ArchiveSession } from '@/shared/types/common';

const UID = 'guest_a45_trash';
const wrapper = ({ children }: { children: ReactNode }) => React.createElement(LanguageProvider, null, children);

async function seedNote(title: string, daysAgo: number) {
  const id = await LocalDocumentService.createDocument(UID, { title });
  const at = new Date(subDays(new Date(), daysAgo).setHours(10, 0, 0, 0));
  await LocalVersionService.addVersion(UID, id, {
    content: 'синтетика три', previousContent: '', wordCount: 2, duration: 60, wpm: 10, versionNumber: 1, sessionStartedAt: at, savedAt: at,
  });
  const db = await getLocalDb(UID);
  const doc = await db.get('documents', id);
  await db.put('documents', { ...doc!, totalWords: 2, sessionsCount: 1, firstSessionAt: at.getTime(), lastSessionAt: at.getTime() });
  return id;
}

describe('A45: день только из корзины — серия одна на всех экранах', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); });

  it('главный, профиль, архив и «лучшая серия» сходятся', async () => {
    await seedNote('MARKER_DAILY_A45_3', 3);
    await seedNote('MARKER_DAILY_A45_2', 2);
    const y = await seedNote('MARKER_DAILY_A45_1', 1);
    await seedNote('MARKER_DAILY_A45_0', 0);
    await LocalDocumentService.trashDocument(y, Date.now(), UID);

    const log = renderHook(() => useLifeLog(UID, true), { wrapper });
    await waitFor(() => expect(log.result.current.loading).toBe(false));
    const home = renderHook(() => useStreak(log.result.current.writingDays, UID)).result.current?.days;
    const all = (await loadAllSessions(UID, null)).sessions as ArchiveSession[];
    const profile = calculateStreak(all as Session[]);
    const archive = calculateStreak(all.filter(s => !s.trashedAt));   // useArchiveData.ts:23 activeSessions
    const best = calculateBestStreak(all as Session[]);               // StreakRibbon.tsx:51
    expect({ home, profile, archive, best }).toEqual({ home, profile: home, archive: home, best: home });
    // Дейлик 09.12-2 (Nit): само число — день из корзины закрыт заморозкой, серия 4.
    // Мутация: мост не ставится ни на одном экране — красный (раньше тест сверял только равенство).
    expect(home).toBe(4);
  });
});
