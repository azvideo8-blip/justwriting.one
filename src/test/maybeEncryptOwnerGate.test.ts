// Аудит 03.12 правило 5 (подозрение 1): maybeEncrypt без владельца (uid) или с `false`
// при отсутствии ключа возвращает документ ОТКРЫТЫМ — запрет EA-16 («без ключа в облако
// не уходит») включается только uid или `true`. Сегодня все вызовы передают его — держит
// это внимательность. Ворота: каждый вызов в боевом коде — с четвёртым аргументом,
// и это не `false`/`undefined`.
// Мутация: убрать четвёртый аргумент у любого вызова — красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'testing') walk(p, out); }
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

/** Аргументы вызова верхнего уровня (скобки и литералы вложены). */
function topArgs(text: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0, cur = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if ('([{'.includes(c)) { depth++; if (depth === 1) continue; }
    if (')]}'.includes(c)) { depth--; if (depth === 0) { args.push(cur.trim()); return args; } }
    if (c === ',' && depth === 1) { args.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  return args;
}

const calls: Array<[string, string[]]> = [];
for (const f of walk(join(process.cwd(), 'src'))) {
  // Комментарии — не вызовы (длина сохраняется, номера строк те же).
  const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length));
  const rel = relative(process.cwd(), f).split(sep).join('/');
  for (const m of text.matchAll(/\bmaybeEncrypt\s*\(/g)) {
    if (/function\s+$/.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    calls.push([`${rel}:${text.slice(0, m.index).split('\n').length}`, topArgs(text, m.index + m[0].length - 1)]);
  }
}

describe('maybeEncrypt всегда знает владельца', () => {
  it('скан не слепой', () => expect(calls.length).toBeGreaterThan(20));
  it.each(calls)('%s', (_site, args) => {
    const owner = args.filter(a => a !== '')[3];
    expect(owner, 'нет четвёртого аргумента — без ключа документ уйдёт открытым').toBeDefined();
    expect(['false', 'undefined', 'null']).not.toContain(owner);
  });
});
