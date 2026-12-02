import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * M1 (пентест 02.12, 0050): у anon нет прав на таблицы public. Supabase выдаёт их
 * по умолчанию, 0050 снимает и права, и правило по умолчанию. Ворота класса:
 * ни одна миграция не выдаёт anon ничего (`grant … to anon`, `… grant … to anon`
 * в default privileges). Нужен анониму доступ — это решение владельца и правка
 * этих ворот, а не строчка в миграции.
 */
const DIR = join(process.cwd(), 'supabase/migrations');

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('M1: миграции не выдают прав anon', () => {
  const files = readdirSync(DIR).filter(f => f.endsWith('.sql')).sort();

  it('ни одного grant … to anon', () => {
    const hits: string[] = [];
    for (const f of files) {
      for (const stmt of stripComments(readFileSync(join(DIR, f), 'utf8')).split(';')) {
        if (/\bgrant\b[\s\S]*\bto\b[\s\S]*\banon\b/i.test(stmt)) hits.push(`${f}: ${stmt.trim().replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('0050 снимает права anon и правило по умолчанию', () => {
    const sql = stripComments(readFileSync(join(DIR, '0050_revoke_anon_tables.sql'), 'utf8')).toLowerCase();
    expect(sql).toContain('revoke all on all tables in schema public from anon');
    expect(sql).toContain('alter default privileges for role postgres in schema public revoke all on tables from anon');
  });
});
