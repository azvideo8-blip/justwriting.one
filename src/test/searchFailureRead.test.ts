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

const sites: Array<[string, string, string | null]> = [];
const plainSites: Array<[string, string]> = [];
for (const f of files) {
  const lines = readFileSync(f, 'utf8').split('\n');
  const rel = relative(ROOT, f).split('\\').join('/');
  lines.forEach((l, i) => {
    if (/function searchNotes(Multi)?\b|export \{|import /.test(l)) return;
    if (/\bsearchNotesMulti\s*\(/.test(l)) {
      // EC-7: `.failed` — у того объекта, куда лёг результат (не у соседнего).
      const v = /(?:const|let)\s+(\w+)\s*=\s*await\s+searchNotesMulti\(/.exec(l)?.[1] ?? null;
      sites.push([`${rel}:${i + 1}`, lines.slice(i, i + 30).join('\n'), v]);
    } else if (/\bsearchNotes\(/.test(l) && !rel.endsWith('searchNotesMulti.ts')) {
      plainSites.push([`${rel}:${i + 1}`, l]);
    }
  });
}

/** EC-7: searchNotes отдаёт список; сбой вектора — только через onRerankMeta(embedFailed). */
const BENCH = new Set(['features/ai/pages/RerankBenchPage.tsx']);

describe('каждый вызов searchNotesMulti читает failed', () => {
  it('скан не слепой: вызовов не меньше трёх', () => {
    expect(sites.length).toBeGreaterThanOrEqual(3);
  });
  it.each(sites)('%s', (_site, text, v) => {
    expect(text).toMatch(v ? new RegExp(`\\b${v}\\.failed\\b`) : /\.failed\b/);
  });
  // EC-7 (исследование 03.12, W-3): и прямой searchNotes — читает embedFailed, кроме стенда.
  it.each(plainSites.filter(([site]) => !BENCH.has(site.replace(/:\d+$/, ''))).length > 0
    ? plainSites.filter(([site]) => !BENCH.has(site.replace(/:\d+$/, '')))
    : [['нет вызовов', 'onRerankMeta'] as [string, string]])('searchNotes %s читает сбой вектора', (_site, text) => {
    expect(text, 'вызов без onRerankMeta — сбой вектора не узнать').toMatch(/onRerankMeta/);
  });
});
