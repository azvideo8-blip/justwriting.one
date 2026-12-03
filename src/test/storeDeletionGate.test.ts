import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * SYS-5 (0052): удаление ИИ-записи доходит до других устройств через журнал
 * удалений. Ворота класса «правка в одном входе, а прод ходит другим»: записи
 * облака забирает ровно один вход — restoreAIDataFromCloud, и он читает журнал
 * удалений раньше записей (запись, созданная заново между запросами, стирает
 * свою отметку и приходит вторым запросом). Новый читатель записей — сюда же.
 */
const READERS_ALLOWED = new Set([
  'src/features/ai/services/AIRestoreService.ts', // забор — применяет журнал
  'src/core/crypto/encryptMigration.ts', // перешифровка своих строк, не забор
  // EC-7 (исследование 03.12, W-3): и одиночные чтения, и страницы — getLocalStoreRecord*.
  'src/core/services/LocalStoreSyncService.ts', // сверка перед своей записью/удалением (CAS), не забор: строки не применяются к базе
  'src/features/ai/services/AIDerivedDataSyncService.ts', // опись для «Синхронизировать данные ИИ», без применения к базе
  'src/core/utils/streakFreeze.ts', // одна строка заморозок, объединение с локальной — удалений у неё нет
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'testing') walk(p, out); }
    // Дейлик 03.12 Н-3: пути в прямых слэшах — на Windows join даёт обратные, и ворота краснели.
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p.split(sep).join('/'));
  }
  return out;
}

describe('SYS-5: забор ИИ-записей применяет журнал удалений', () => {
  it('записи облака читают только известные входы', () => {
    const readers = walk('src').filter(f => /\bgetLocalStoreRecord\w*\s*\(/.test(readFileSync(f, 'utf8'))
      && !f.startsWith('src/core/data/'));
    expect(readers.filter(f => !READERS_ALLOWED.has(f))).toEqual([]);
  });

  it('restoreAIDataFromCloud читает журнал удалений раньше записей', () => {
    const src = readFileSync('src/features/ai/services/AIRestoreService.ts', 'utf8');
    const del = src.indexOf('getLocalStoreDeletionsSince(userId, sinceMs)');
    const rec = src.indexOf('getLocalStoreRecords(userId, undefined, sinceMs)');
    expect(del).toBeGreaterThan(0);
    expect(rec).toBeGreaterThan(del);
  });
});
