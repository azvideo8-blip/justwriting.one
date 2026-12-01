// Дейлик 01.12 Н-2 (правило, а не точка): searchNotesMulti на сбое возвращает
// {notes: [], failed: true}, а не бросает. Вход, который читает только notes, выдаёт
// сбой за «таких записей нет» — так было у поиска по имени. Каждый вызов вне тестов
// обязан прочитать `.failed` в ближайших 30 строках.
// Мутация: убрать `if (extra.failed)` в aiChatContext.ts → красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const files: string[] = [];
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'node_modules') walk(p); }
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) files.push(p);
  }
};
walk(ROOT);

const sites: Array<[string, string]> = [];
for (const f of files) {
  const lines = readFileSync(f, 'utf8').split('\n');
  lines.forEach((l, i) => {
    if (!/\bsearchNotesMulti\(/.test(l) || /function searchNotesMulti|export \{|import /.test(l)) return;
    sites.push([`${relative(ROOT, f)}:${i + 1}`, lines.slice(i, i + 30).join('\n')]);
  });
}

describe('каждый вызов searchNotesMulti читает failed', () => {
  it('скан не слепой: вызовов не меньше трёх', () => {
    expect(sites.length).toBeGreaterThanOrEqual(3);
  });
  it.each(sites)('%s', (_site, text) => {
    expect(text).toMatch(/\.failed\b/);
  });
});
