// Дейлик 02.12 Н-2 (правило, а не точка): тема разговора с другого устройства несёт
// чужой местный номер; своя копия заметки находится по общему uuid. Правка 0.11.32
// дошла до двух входов из трёх (dialogueCitesHidden, legacyNoteHidden), подсказки и
// экспорт остались на `documentId`. Каждый вызов, куда уходит тема разговора, обязан
// передавать `documentUuid ?? documentId` или номер, найденный noteIdOf.
// Мутация: вернуть `dlg?.documentId` в useAIPageData.ts → красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const files: string[] = [];
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p); }
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) files.push(p);
  }
};
walk(ROOT);

const CALL = /\b(citesHiddenNote|attachedNoteAppendix)\(/g;
// EC-7 (исследование 03.12, W-3): прямые проверки темы по местному номеру —
// `hidden.has(dlg.documentId)`, `noteIdOf(db, dlg.documentId)`.
const DIRECT = /\b\w*[Hh]idden\w*\.has\(\s*\w+\??\.documentId\s*\)|\bnoteIdOf\([^)]*\b\w+\??\.documentId\s*\)/;
const sites: Array<[string, string]> = [];
const direct: string[] = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  const rel = relative(ROOT, f);
  // Вызов целиком — до закрывающей скобки с учётом вложенных (аргументы на нескольких строках).
  for (const m of text.matchAll(CALL)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (/function\s+$|import[^;]*$/.test(before)) continue;
    let depth = 0, end = m.index + m[0].length - 1;
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++;
      else if (text[end] === ')' && --depth === 0) break;
    }
    sites.push([`${rel}:${text.slice(0, m.index).split('\n').length}`, text.slice(m.index, end + 1)]);
  }
  text.split('\n').forEach((l, i) => { if (DIRECT.test(l) && !/documentUuid/.test(l)) direct.push(`${rel}:${i + 1}: ${l.trim()}`); });
}

describe('тема разговора — по общему uuid', () => {
  it('скан не слепой: вызовов не меньше двух', () => expect(sites.length).toBeGreaterThanOrEqual(2));
  it.each(sites)('%s', (_site, call) => {
    // Голый `<x>.documentId` без uuid — чужой местный номер у разговора с другого устройства.
    expect(/\.documentId\b/.test(call) && !/documentUuid/.test(call), call.trim()).toBe(false);
  });
  it('нет прямых проверок темы по местному номеру', () => expect(direct).toEqual([]));
});
