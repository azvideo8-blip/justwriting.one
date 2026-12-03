// Дейлик 02.12 Н-1 + SYS-1 (правило «правка класса — вместе с воротами»): решение
// «восстановили на другом устройстве / облако не ответило» обязано стоять ДО
// стирания на каждом входе StorageService, который сносит локальную строку вместе
// с облачной (`remove: true`). Ветка «замок занят» уже раз оказалась мимо стража.
// Мутация: убрать restoredElsewhereGate на любом входе → красный.
//
// EC-7 (исследование 03.12, W-3): прежний скан видел одну строку `remove: true` в одном
// файле. Теперь — каждый вызов локального удаления заметки во всём src (аргументы на
// следующих строках, опции в переменной, LocalDocumentService напрямую): вход —
// строкой в KNOWN; вход со стиранием облака — со стражем выше в той же функции.
// Мутация: позвать LocalDocumentService.deleteDocument из нового файла → красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const CALL = /\b(?:LocalStorageService|LocalDocumentService)\.deleteDocument\s*\(/g;

/** `файл` → почему этот вход может стирать локальную строку. */
const KNOWN: Record<string, string> = {
  'src/core/services/LocalStorageService.ts': 'обёртка над LocalDocumentService — зовут только входы ниже',
  'src/core/services/StorageService.ts': 'общая точка: удаление со стиранием облака — под restoredElsewhereGate; «убрать локальную копию» — под отказами last_copy/local_ahead/too_large',
  'src/core/services/CloudSyncService.ts': 'откат только что скачанной копии, если удаление пришло посреди скачивания',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'testing') walk(p, out); }
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

const files = walk(join(process.cwd(), 'src')).map(p => ({ path: relative(process.cwd(), p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));
// Ревью 0.11.36: для .test() — своё выражение без /g (lastIndex переносился между
// файлами, и новый вызывающий в следующем файле пропускался).
const CALL_ONE = new RegExp(CALL.source);
const callers = files.filter(f => CALL_ONE.test(f.text.replace(/\/\/[^\n]*/g, '')));

describe('удаление со стиранием облака — после стража восстановления', () => {
  it('каждый, кто стирает локальную строку заметки, — в KNOWN', () => {
    expect(callers.map(f => f.path).filter(p => !KNOWN[p])).toEqual([]);
  });

  const storage = files.find(f => f.path === 'src/core/services/StorageService.ts')!.text;
  const lines = storage.split('\n');
  // Вызов целиком (аргументы могут уйти на следующие строки) — до закрывающей `);`.
  const sites = [...storage.matchAll(CALL)].map(m => {
    const line = storage.slice(0, m.index).split('\n').length - 1;
    const call = storage.slice(m.index, storage.indexOf(');', m.index) + 2);
    // Два аргумента (номер, владелец) — только локальная копия; третий (опции, в том числе
    // переменной) — считаем стиранием облака, если явно не `remove: false`.
    const twoArgs = /^\w+\.deleteDocument\s*\(\s*[\w.]+\s*,\s*[\w.]+\s*\);$/.test(call.replace(/^\w+\./, 'X.'));
    return { line, wipesCloud: !twoArgs && !/remove:\s*false/.test(call) };
  });

  it('скан не слепой: входов со стиранием облака не меньше двух', () => {
    expect(sites.filter(s => s.wipesCloud).length).toBeGreaterThanOrEqual(2);
  });

  it.each(sites.filter(s => s.wipesCloud).map(s => [`StorageService.ts:${s.line + 1}`, s.line] as const))('%s — страж выше в той же функции', (_n, i) => {
    // Ближайшее начало функции выше (обычной, метода объекта или стрелочной) — граница поиска.
    let start = i;
    while (start > 0 && !/^\s*(async function |function |async \w+\(|\w+\s*:\s*async\b|(const|let) \w+ = async\b.*=>)/.test(lines[start]!)) start--;
    expect(lines.slice(start, i).join('\n'), 'нет restoredElsewhereGate до стирания').toMatch(/restoredElsewhereGate\(/);
  });
});
