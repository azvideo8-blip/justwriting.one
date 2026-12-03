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
/** Файл → методы облачного чтения, которые ему можно (ревью 0.11.36: не весь файл —
 *  новый забор `getLocalStoreRecords(` в файле со сверкой иначе прошёл бы). */
const READERS_ALLOWED: Record<string, readonly string[]> = {
  'src/features/ai/services/AIRestoreService.ts': ['getLocalStoreRecords', 'getLocalStoreRecord'], // забор — применяет журнал; одиночное — добор сегментов разговора по head
  'src/core/crypto/encryptMigration.ts': ['getLocalStoreRecords', 'getLocalStoreRecord'], // перешифровка своих строк, не забор
  // EC-7 (исследование 03.12, W-3): одиночные чтения и страницы — getLocalStoreRecord*.
  'src/core/services/LocalStoreSyncService.ts': ['getLocalStoreRecord', 'getLocalStoreRecordPages', 'getLocalStoreRecordsByKeyPrefix', 'getLocalStoreRecordCounts'], // сверка перед своей записью/удалением (CAS), не забор
  'src/features/ai/services/AIDerivedDataSyncService.ts': ['getLocalStoreRecordCounts'], // опись для «Синхронизировать данные ИИ»
  'src/core/utils/streakFreeze.ts': ['getLocalStoreRecord'], // одна строка заморозок
};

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
    const bad: string[] = [];
    for (const f of walk('src')) {
      if (f.startsWith('src/core/data/')) continue;
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\b(getLocalStoreRecord\w*)\s*\(/g)) {
        if (!(READERS_ALLOWED[f] ?? []).includes(m[1]!)) bad.push(`${f}: ${m[1]}`);
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('restoreAIDataFromCloud читает журнал удалений раньше записей', () => {
    const src = readFileSync('src/features/ai/services/AIRestoreService.ts', 'utf8');
    const del = src.indexOf('getLocalStoreDeletionsSince(userId, sinceMs)');
    const rec = src.indexOf('getLocalStoreRecords(userId, undefined, sinceMs)');
    expect(del).toBeGreaterThan(0);
    expect(rec).toBeGreaterThan(del);
  });
});
