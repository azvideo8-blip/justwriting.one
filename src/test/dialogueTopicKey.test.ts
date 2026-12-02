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

const CALL = /\b(citesHiddenNote|attachedNoteAppendix)\(/;
const sites: Array<[string, string]> = [];
for (const f of files) {
  readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
    if (CALL.test(l) && !/function (citesHiddenNote|attachedNoteAppendix)|import /.test(l)) sites.push([`${relative(ROOT, f)}:${i + 1}`, l]);
  });
}

describe('тема разговора — по общему uuid', () => {
  it('скан не слепой: вызовов не меньше двух', () => expect(sites.length).toBeGreaterThanOrEqual(2));
  it.each(sites)('%s', (_site, line) => {
    // Голый `<x>.documentId` без uuid — чужой местный номер у разговора с другого устройства.
    expect(/\.documentId\b/.test(line) && !/documentUuid/.test(line), line.trim()).toBe(false);
  });
});
