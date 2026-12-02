// Дейлик 02.12 Н-1 + SYS-1 (правило «правка класса — вместе с воротами»): решение
// «восстановили на другом устройстве / облако не ответило» обязано стоять ДО
// стирания на каждом входе StorageService, который сносит локальную строку вместе
// с облачной (`remove: true`). Ветка «замок занят» уже раз оказалась мимо стража.
// Мутация: убрать restoredElsewhereGate на любом входе → красный.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, '..', 'core/services/StorageService.ts'), 'utf8').split('\n');
const sites = src.map((l, i) => [i, l] as const).filter(([, l]) => /LocalStorageService\.deleteDocument\(.*remove: true/.test(l));

describe('удаление со стиранием облака — после стража восстановления', () => {
  it('скан не слепой: входов не меньше двух', () => expect(sites.length).toBeGreaterThanOrEqual(2));
  it.each(sites.map(([i, l]) => [`StorageService.ts:${i + 1}`, i, l] as const))('%s', (_site, i) => {
    // Ближайшее начало функции выше — граница поиска стража.
    let start = i;
    while (start > 0 && !/^\s*(async function |async \w+\(|function )/.test(src[start]!)) start--;
    const body = src.slice(start, i).join('\n');
    expect(body, 'нет restoredElsewhereGate до стирания').toMatch(/restoredElsewhereGate\(/);
  });
});
