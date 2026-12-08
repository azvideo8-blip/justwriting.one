// Дейлик 08.12: WD-1 убрал корзину из дней письма. Профиль (useProfileStats.ts:149) зовёт
// consumeStreakFreezes по тем же сессиям и ЗАПИСЫВАЕТ заморозку (одна на месяц) — заметка,
// убранная в корзину по ошибке, тратит заморозку месяца; восстановление её не возвращает.
// До WD-1 (d1813b39) заметка в корзине давала день — заморозка не тратилась.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { subDays } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { LocalVersionService } from '@/core/services/LocalVersionService';
import { loadAllSessions } from '@/core/services/UnifiedSessionLoader';
import { consumeStreakFreezes } from '@/core/utils/utils';
import { getFrozenDates } from '@/core/utils/streakFreeze';

const UID = 'guest_audit0812_freeze';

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
// Путь профиля: useProfileStats.ts:137 + :149.
const profileVisit = async () => consumeStreakFreezes((await loadAllSessions(UID, null)).sessions, UID);

describe('корзина и заморозка серии', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); });

  it('заметка в корзину и обратно — заморозка месяца не потрачена', async () => {
    await seedNote('MARKER_DAILY_0812_3', 3);
    await seedNote('MARKER_DAILY_0812_2', 2);
    const y = await seedNote('MARKER_DAILY_0812_1', 1);
    await profileVisit();
    expect([...getFrozenDates(UID)]).toEqual([]);

    await LocalDocumentService.trashDocument(y, Date.now(), UID);
    await profileVisit();                       // заход в профиль, пока заметка в корзине
    await LocalDocumentService.restoreDocument(y, UID);
    await profileVisit();

    expect([...getFrozenDates(UID)], 'заморозка потрачена на день, который был').toEqual([]);
  });
});
