import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * EC-1 (исследование 03.12, вариант 2; дейлик 03.12 Н-1): повтор вызова модели несёт
 * payload, собранный до первой отправки. Заметку могли скрыть, пока первый запрос
 * шёл и падал. Каждый повтор — под `retryStillVisible(` (одна точка, hiddenNoteIds.ts)
 * не дальше трёх строк выше.
 *
 * Повтор = переприсваивание результата вызова модели (`x = await AIService.m(`,
 * `callableChat(`, `streamChat(`, `callAi(`). Первая отправка тоже бывает
 * переприсваиванием — она в FIRST_SENDS с причиной. Новый вызов в такой форме —
 * красный, пока не решено: повтор (поставь страж) или первая отправка (впиши строку).
 * Мутация: убрать retryStillVisible перед запасным callableChat в useAIChat.ts — красный.
 */
const RESEND = /^\s*[a-zA-Z_.]+ = await (?:AIService\.\w+|callableChat|streamChat|callAi\b[^(]*|retryAfterTokenRefresh)\(/;

/** `файл|вызов` → почему это не повтор. */
const FIRST_SENDS: Record<string, string> = {
  'src/features/ai/hooks/useAIChat.ts|fullText = await callableChat': 'поток недоступен — первая и единственная отправка хода (вторая такая же строка — запасной вызов, под стражем)',
  'src/features/ai/hooks/useAIChat.ts|fullText = await streamChat': 'первая отправка хода',
  // Отказ AUTH_REQUIRED дан сервером до поставщика: модель текста не видела, повтор —
  // первая отправка, окно = обновление токена (секунды), как между сборкой и отправкой (Ч-3).
  'src/features/ai/services/AIService.ts|const data = await retryAfterTokenRefresh': 'AUTH_REQUIRED — отказ до поставщика',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== '__tests__' && n !== 'testing') walk(p, out); }
    else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p.split(sep).join('/'));
  }
  return out;
}

describe('EC-1: каждый повтор вызова модели перечитывает видимость источников', () => {
  it('переприсваивания вызова модели — под стражем или в списке первых отправок', () => {
    const bad: string[] = [];
    const firstSeen = new Map<string, number>();
    for (const f of walk('src')) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        const tokenRetry = /= await retryAfterTokenRefresh\(/.test(l);
        if (!RESEND.test(l) && !tokenRetry) return;
        const call = l.trim().replace(/\(.*$/, '');
        const key = `${f}|${call}`;
        const guarded = lines.slice(Math.max(0, i - 3), i).some(p => /retryStillVisible\(/.test(p));
        if (guarded) return;
        // Первая отправка в списке — одно место на строку; второе такое же — повтор без стража.
        if (FIRST_SENDS[key] && !firstSeen.has(key)) { firstSeen.set(key, i + 1); return; }
        bad.push(`${f}:${i + 1} ${call}`);
      });
    }
    expect(bad, 'повтор без retryStillVisible').toEqual([]);
    expect([...firstSeen.keys()].sort(), 'устаревшая строка FIRST_SENDS').toEqual(Object.keys(FIRST_SENDS).sort());
  });
});
