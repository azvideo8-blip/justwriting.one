// Дейлик 01.12 Н-3 (правило, а не точка): поле ввода тега мельче 16 px — iPhone
// приближает экран при фокусе. 0.11.30 закрыл архив и «Инфо», лист «Завершить»
// остался на 15 px. Поля ввода тега во всех трёх местах — от 16 px.
// Мутация: вернуть text-[15px] в FinishModalTags.tsx → красный.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = [
  'features/writing/components/FinishModalTags.tsx',
  'features/archive/components/InlineTags.tsx',
  'features/archive/components/MobileTagSheet.tsx',
];

describe('поле ввода тега на телефоне — не мельче 16 px', () => {
  it.each(FILES)('%s', (f) => {
    const lines = readFileSync(join(__dirname, '..', f), 'utf8').split('\n')
      .filter(l => /bg-transparent/.test(l) && /text-\[\d+px\]/.test(l));
    expect(lines.length, 'скан не нашёл поле ввода').toBeGreaterThan(0);
    for (const l of lines) {
      const px = Number(/text-\[(\d+)px\]/.exec(l)![1]);
      expect(px, l.trim()).toBeGreaterThanOrEqual(16);
    }
  });
});
