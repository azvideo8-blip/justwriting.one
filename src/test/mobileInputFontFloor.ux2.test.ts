// UX-2 (дейлик 01.12 Н-3: «правило, а не точка»): на сенсорных поле ввода не мельче
// 16 px — iPhone приближает страницу при фокусе. Одно правило в index.css; поля,
// которым нужен кегль крупнее (data-big-input), обязаны иметь его в своём классе.
// Мутация: поставить 15px или убрать блок @media (pointer: coarse) → первый тест красный;
// убрать text-[22px] у поля с data-big-input → второй красный.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..');
const css = readFileSync(join(SRC, 'index.css'), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n);
    if (n === '__tests__' || n === 'node_modules') return [];
    return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

describe('поля ввода на телефоне — не мельче 16 px (UX-2)', () => {
  it('index.css: правило для pointer: coarse на input/textarea/select, 16 px', () => {
    const m = /@media \(pointer: coarse\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(m, 'нет блока @media (pointer: coarse)').not.toBeNull();
    const body = m![1]!;
    expect(body).toMatch(/\binput\b/);
    expect(body).toMatch(/\btextarea\b/);
    expect(body).toMatch(/\bselect\b/);
    expect(Number(/font-size:\s*(\d+)px/.exec(body)?.[1])).toBeGreaterThanOrEqual(16);
    expect(body).toContain(':not([data-big-input])');
  });

  it('поле с data-big-input держит кегль ≥ 16 px в своём классе', () => {
    let found = 0;
    for (const f of walk(SRC)) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/data-big-input[\s\S]{0,400}?className="([^"]*)"/g)) {
        found += 1;
        const sizes = [...m[1]!.matchAll(/(?<![\w:-])text-(?:\[(\d+(?:\.\d+)?)px\]|(base|lg|xl|2xl|3xl|4xl))/g)];
        expect(sizes.length, `${f}: нет крупного кегля`).toBeGreaterThan(0);
        for (const [, px] of sizes) if (px) expect(Number(px), f).toBeGreaterThanOrEqual(16);
      }
    }
    expect(found, 'скан не нашёл полей с data-big-input').toBeGreaterThanOrEqual(2);
  });
});
