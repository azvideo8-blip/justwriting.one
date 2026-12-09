// Аудит 09.12 A45. Синтетика (MARKER_DAILY_A45). 1456e249 закрыл «облачная без версий → пустой
// файл» только в exportRefusalKey (превью, «Сохранить как…»). Полная выгрузка
// (AccountExportSection.tsx:63/72 и :100) идёт hydrateSessionContent → loadSessionContent
// (`!latest` → '' без флага) → exportAllAsZip — пустой файл, посчитанный как выгруженный.
import { describe, it, expect, vi } from 'vitest';
import type { ArchiveSession, ExportStrings } from '@/shared/types/common';

vi.mock('@/core/data/providers/versions', async (orig) => ({
  ...(await orig<typeof import('@/core/data/providers/versions')>()), getLatestVersion: vi.fn(async () => null),
}));
const dl = vi.hoisted(() => ({ downloadBlob: vi.fn() }));
vi.mock('@/shared/utils/downloadBlob', () => dl);
vi.mock('@/shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { hydrateSessionContent } from '@/core/services/UnifiedSessionLoader';
import { exportAllAsZip } from '@/core/services/ExportAllService';

const S: ExportStrings = { date: 'd', words: 'w', time: 't', tags: 'g', untitled: 'u', untitledFilename: 'f' };
// Строка облачной заметки — как её строит loadAllSessions (UnifiedSessionLoader.ts:257-283).
const cloudRow = {
  id: 'cloud_a45', userId: 'u1', content: '', duration: 600, wordCount: 50, charCount: 0, wpm: 0,
  title: 'MARKER_DAILY_A45', tags: [], createdAt: new Date(2026, 11, 8, 9), sessionStartTime: new Date(2026, 11, 8, 9).getTime(),
  _isLocal: false, _contentNotLoaded: true, _totalWords: 50,
} as unknown as ArchiveSession;

describe('A45: полная выгрузка, облачная заметка без версий', () => {
  it('не пишет пустой файл как выгруженный', async () => {
    const sessions = await hydrateSessionContent([cloudRow], 'u1');
    const r = await exportAllAsZip(sessions as ArchiveSession[], S);
    expect(r, 'пустая заметка (50 слов в облаке) посчитана выгруженной').toEqual({ exported: 0, skipped: 1 });
  });
});
