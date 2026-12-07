import { describe, it, expect } from 'vitest';
import {
  localDocToLifeLog,
  groupSessionsByDate,
  computeDailySummary,
} from '../lifeLogUtils';
import { LocalDocument } from '../../../../core/storage/localDb';
import type { Session } from '../../../../types';
// Timestamp import removed — we now use Date instead of Timestamp

function makeLocalDoc(overrides: Partial<LocalDocument> = {}): LocalDocument {
  return {
    id: 'local1',
    guestId: 'user1',
    title: 'Test Doc',
    totalWords: 100,
    totalDuration: 600,
    currentVersion: 1,
    sessionsCount: 1,
    firstSessionAt: Date.now() - 3600000,
    lastSessionAt: Date.now(),
    tags: [],
    labelId: undefined,
    linkedCloudId: undefined,
    ...overrides,
  };
}

describe('localDocToLifeLog', () => {
  it('hasCloud=true → storage.cloud=true', () => {
    const result = localDocToLifeLog(makeLocalDoc(), true);
    expect(result.storage).toEqual({ local: true, cloud: true });
  });

  it('hasCloud=false → storage.cloud=false', () => {
    const result = localDocToLifeLog(makeLocalDoc(), false);
    expect(result.storage).toEqual({ local: true, cloud: false });
  });

  it('labelId undefined → labelId undefined', () => {
    const result = localDocToLifeLog(makeLocalDoc({ labelId: undefined }), false);
    expect(result.labelId).toBeUndefined();
  });

  it('linkedCloudId present → cloudId set', () => {
    const result = localDocToLifeLog(makeLocalDoc({ linkedCloudId: 'cloud1' }), true);
    expect(result.cloudId).toBe('cloud1');
  });

  it('linkedCloudId undefined → cloudId undefined', () => {
    const result = localDocToLifeLog(makeLocalDoc({ linkedCloudId: undefined }), false);
    expect(result.cloudId).toBeUndefined();
  });
});

describe('groupSessionsByDate', () => {
  const t = (key: string) => key;
  const language = 'en';

  // WD-1: журнал строится из строк загрузчика (Session), не из LifeLogDocument.
  function makeLifeLogDoc(o: { localId?: string; lastSessionAt?: number } = {}): Session {
    const at = o.lastSessionAt ?? Date.now();
    return { id: o.localId ?? 's1', userId: 'u', content: '', createdAt: new Date(at), sessionStartTime: at, duration: 60, wordCount: 100, charCount: 0, wpm: 0, title: 'Doc' } as Session;
  }

  it('session today → group label = t("lifelog_group_today")', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const doc = makeLifeLogDoc({ lastSessionAt: now.getTime() });
    const groups = groupSessionsByDate([doc], startOfToday, t, language);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe('lifelog_group_today');
  });

  it('session yesterday → group label = t("lifelog_group_yesterday")', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(startOfToday.getTime() - 86400000);
    const doc = makeLifeLogDoc({ lastSessionAt: yesterday.getTime() });
    const groups = groupSessionsByDate([doc], startOfToday, t, language);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe('lifelog_group_yesterday');
  });

  it('multiple sessions same day → one group, multiple entries', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const d1 = makeLifeLogDoc({ localId: 's1', lastSessionAt: now.getTime() });
    const d2 = makeLifeLogDoc({ localId: 's2', lastSessionAt: now.getTime() });
    const groups = groupSessionsByDate([d1, d2], startOfToday, t, language);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessions).toHaveLength(2);
  });

  it('deduplicates: single doc not duplicated', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const doc = makeLifeLogDoc({ localId: 's1', lastSessionAt: now.getTime() });
    const groups = groupSessionsByDate([doc], startOfToday, t, language);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessions).toHaveLength(1);
  });

  it('groups sorted desc by date', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(startOfToday.getTime() - 86400000);
    const d1 = makeLifeLogDoc({ localId: 's1', lastSessionAt: now.getTime() });
    const d2 = makeLifeLogDoc({ localId: 's2', lastSessionAt: yesterday.getTime() });
    const groups = groupSessionsByDate([d1, d2], startOfToday, t, language);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.label).toBe('lifelog_group_today');
    expect(groups[1]?.label).toBe('lifelog_group_yesterday');
  });

  it('empty inputs → []', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    expect(groupSessionsByDate([], startOfToday, t, language)).toEqual([]);
  });
});

describe('computeDailySummary', () => {
  it('only today docs count toward totalWords and totalMinutes', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const docs: Session[] = [
      { id: 'Today', userId: 'u', content: '', createdAt: new Date(now.getTime()), sessionStartTime: now.getTime(), title: 'Today', wordCount: 200, duration: 120, charCount: 0, wpm: 0 } as Session,
    ];
    const result = computeDailySummary(docs, startOfToday);
    expect(result.totalWords).toBe(200);
    expect(result.totalMinutes).toBe(2);
  });

  it('yesterday doc is excluded', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayTs = startOfToday.getTime() - 86400000;
    const docs: Session[] = [
      { id: 'Yesterday', userId: 'u', content: '', createdAt: new Date(yesterdayTs), sessionStartTime: yesterdayTs, title: 'Yesterday', wordCount: 500, duration: 3600, charCount: 0, wpm: 0 } as Session,
    ];
    const result = computeDailySummary(docs, startOfToday);
    expect(result.totalWords).toBe(0);
    expect(result.totalMinutes).toBe(0);
  });

  it('totalMinutes = round(totalDuration / 60)', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const docs: Session[] = [
      { id: 'Doc', userId: 'u', content: '', createdAt: new Date(now.getTime()), sessionStartTime: now.getTime(), title: 'Doc', wordCount: 0, duration: 90, charCount: 0, wpm: 0 } as Session,
    ];
    const result = computeDailySummary(docs, startOfToday);
    expect(result.totalMinutes).toBe(2);
  });

  it('empty docs → { totalWords: 0, totalMinutes: 0 }', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const result = computeDailySummary([], startOfToday);
    expect(result).toEqual({ totalWords: 0, totalMinutes: 0 });
  });

  it('DA-4: note with 5000 words started in past with one today version of +20 words counts only 20 today', () => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayTs = startOfToday.getTime() - 86400000;
    const docs: Session[] = [
      {
        id: 'd', userId: 'u', content: '', title: 'Long Novel', createdAt: new Date(yesterdayTs), sessionStartTime: yesterdayTs,
        wordCount: 5020, duration: 7380, charCount: 0, wpm: 0,
        sittings: [
          { id: 'v1', documentId: 'd', version: 1, savedAt: yesterdayTs, wordsAdded: 5000, duration: 7200 },
          { id: 'v2', documentId: 'd', version: 2, savedAt: now.getTime(), wordsAdded: 20, duration: 180 },
        ],
      } as Session,
    ];
    const result = computeDailySummary(docs, startOfToday);
    expect(result.totalWords).toBe(20);
    expect(result.totalMinutes).toBe(3);
  });
});
