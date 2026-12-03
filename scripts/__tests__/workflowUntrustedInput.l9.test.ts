// Аудит безопасности 02.12 (L-9): имя ветки и поля события задаёт тот, кто пушит;
// подстановка `${{ github.ref }}` прямо в текст `run:` исполняла ветку вида
// ``a"$(…)"b`` в джобе. Поля события идут в скрипт только через `env:`.
// Мутация: вернуть `"${{ github.ref }}"` в run шага gate (ci.yml) — красный.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Step = { name?: string; run?: string };
// Дейлик 03.12 Н-5: и секреты — подстановка в текст ломала скрипт на `"`/`$` (L-10).
const UNTRUSTED = /\$\{\{\s*(github\.(ref|head_ref|event\.|base_ref)|secrets\.)/;

describe('L-9: поля события не подставляются в текст run', () => {
  it('ни в одном run воркфлоу нет ${{ github.ref/head_ref/event.* }} и ${{ secrets.* }}', () => {
    const hits: string[] = [];
    for (const f of readdirSync('.github/workflows').filter(n => /\.ya?ml$/.test(n))) {
      const wf = parse(readFileSync(`.github/workflows/${f}`, 'utf8')) as { jobs?: Record<string, { steps?: Step[] }> };
      for (const [job, def] of Object.entries(wf.jobs ?? {})) {
        for (const st of def.steps ?? []) {
          if (st.run && UNTRUSTED.test(st.run)) hits.push(`${f}:${job}:${st.name ?? '?'}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
