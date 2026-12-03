// Аудит безопасности 02.12 (L-9): имя ветки и поля события задаёт тот, кто пушит;
// подстановка `${{ github.ref }}` прямо в текст `run:` исполняла ветку вида
// ``a"$(…)"b`` в джобе. Поля события идут в скрипт только через `env:`.
// Мутация: вернуть `"${{ github.ref }}"` в run шага gate (ci.yml) — красный.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Step = { name?: string; run?: string; with?: { script?: string } };
// Дейлик 03.12 Н-5: и секреты — подстановка в текст ломала скрипт на `"`/`$` (L-10).
// EC-7 (исследование 03.12, W-3): и ввод формы запуска, имя автора, выходы шагов и
// джоб, весь объект события — всё, что задаёт не код, а тот, кто запускает.
const UNTRUSTED = /\$\{\{\s*(github\.(ref|head_ref|event\.|base_ref|actor|triggering_actor)|secrets\.|inputs\.|steps\.[^}]*\.outputs|needs\.[^}]*\.outputs|toJSON\(\s*github)/;

describe('L-9: поля события не подставляются в текст run', () => {
  it('ни в одном run воркфлоу нет ${{ github.ref/head_ref/event.* }} и ${{ secrets.* }}', () => {
    const hits: string[] = [];
    for (const f of readdirSync('.github/workflows').filter(n => /\.ya?ml$/.test(n))) {
      const wf = parse(readFileSync(`.github/workflows/${f}`, 'utf8')) as { jobs?: Record<string, { steps?: Step[] }> };
      for (const [job, def] of Object.entries(wf.jobs ?? {})) {
        for (const st of def.steps ?? []) {
          if (st.run && UNTRUSTED.test(st.run)) hits.push(`${f}:${job}:${st.name ?? '?'}`);
          // actions/github-script исполняет `with.script` как JS — та же подстановка.
          if (st.with?.script && UNTRUSTED.test(st.with.script)) hits.push(`${f}:${job}:${st.name ?? '?'}:script`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('самопроверка: ввод формы, автор, выход шага, script — видны', () => {
    for (const bad of ['${{ inputs.what }}', '${{ github.actor }}', '${{ steps.a.outputs.x }}', '${{ needs.b.outputs.y }}', '${{ toJSON(github) }}']) {
      expect(UNTRUSTED.test(`echo "${bad}"`), bad).toBe(true);
    }
    expect(UNTRUSTED.test('echo "$INPUT_WHAT"')).toBe(false);
  });
});
