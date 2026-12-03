import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * SYS-5: удаление ИИ-записи выбирает режим явно. Удаление, о котором просит человек
 * (факт памяти, обещание, собеседник), несёт версию, которую устройство видело
 * (`cloudBaseOf(…)`): правка другого устройства не стирается вслепую. `'any'` —
 * уборка производных удалённой/скрытой заметки или разговора и «забыть всё».
 *
 * Ворота: каждый вызов `scheduleStoreDelete` в боевом коде записан здесь с режимом.
 * Новый вызов или смена режима — красный: реши, чьё это удаление, и допиши строку.
 */
const EXPECTED: Record<string, { any: number; seen: number }> = {
  'src/core/services/LocalDocumentService.ts': { any: 7, seen: 0 }, // каскад удаления заметки
  'src/core/services/noteDerivativePurge.ts': { any: 3, seen: 0 }, // дайджест, грани, портрет скрытой/удалённой заметки
  'src/features/ai/services/AIChatMemoryService.ts': { any: 2, seen: 1 }, // delete — человек; deleteAll («забыть всё»), deleteByDialogue — любая
  'src/features/ai/services/AICommitmentService.ts': { any: 1, seen: 1 }, // delete — человек; deleteAll — любая
  'src/features/ai/services/AIDialogueService.ts': { any: 4, seen: 0 }, // диалоги — своё надгробие; события диалога
  'src/features/ai/services/AIMonthlyDigestService.ts': { any: 1, seen: 0 }, // месяц со скрытой заметкой
  'src/features/ai/services/AIPersonaService.ts': { any: 0, seen: 1 }, // delete — человек
  'src/features/ai/services/AIProfileFacetBuilder.ts': { any: 1, seen: 0 }, // пересборка граней
  'src/features/ai/services/AISummaryService.ts': { any: 1, seen: 0 }, // хронология удалённого разбора
  'src/features/ai/services/NoteAnalysisService.ts': { any: 5, seen: 0 }, // уборка при повторном разборе/скрытии
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'testing') walk(p, out); }
    // Дейлик 03.12 Н-3: пути в прямых слэшах — на Windows join даёт обратные, и ворота краснели.
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p.split(sep).join('/'));
  }
  return out;
}

describe('SYS-5: каждое удаление ИИ-записи выбирает режим', () => {
  it('вызовы scheduleStoreDelete совпадают со списком', () => {
    const found: Record<string, { any: number; seen: number }> = {};
    const unknown: string[] = [];
    for (const f of walk('src')) {
      const src = readFileSync(f, 'utf8');
      // EC-7 (исследование 03.12, W-3): вызов без `;`, ссылка, bind — не скрываются: каждое
      // упоминание вне определения должно разобраться как вызов с режимом.
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
      const mentions = f.endsWith('LocalStoreSyncService.ts') ? 0 : (code.match(/\bscheduleStoreDelete\b/g) ?? []).length;
      const calls = [...code.matchAll(/scheduleStoreDelete\(([^;]*?)\);/g)].length;
      if (mentions > calls) unknown.push(`${f}: ${mentions - calls} упоминаний scheduleStoreDelete не в форме «вызов;» — ссылка, bind или вызов без точки с запятой`);
      for (const m of src.matchAll(/scheduleStoreDelete\(([^;]*?)\);/g)) {
        const args = m[1]!;
        const mode = /,\s*'any'\s*$/.test(args) ? 'any' : /cloudBaseOf\(/.test(args) ? 'seen' : null;
        if (!mode) { unknown.push(`${f}: ${args}`); continue; }
        (found[f] ??= { any: 0, seen: 0 })[mode]++;
      }
    }
    expect(unknown, 'вызов без явного режима').toEqual([]);
    expect(found).toEqual(EXPECTED);
  });
});
