// AQ-1/AQ-2: строки счёта и справки ставит сервер по меткам клиента — внутрь правила
// хода, перед строкой о длине. Мутации: убрать `includes(ARCHIVE_COUNT_MARK)` или
// `includes(ARCHIVE_LOOKUP_MARK)` → свой тест красный; строка после строки о длине →
// «перед строкой о длине».
import { describe, expect, it } from 'vitest';
import { buildChatSystemPrompt } from '../buildChatPrompt.js';
import {
  ARCHIVE_ANSWER_RULE, ARCHIVE_COUNT_MARK, ARCHIVE_LOOKUP_MARK, ARCHIVE_TURN_MARK, COUNT_RULE, LOOKUP_RULE, archiveAnswerRule,
} from '../archiveAnswerRule.js';

const NOTES = '[Возможно релевантные заметки]\n[#a1 · 2026-11-03]\nЗаметка 1: "Бассейн"\nсходила';
const build = (marks: string[], extra: Record<string, unknown> = {}) => buildChatSystemPrompt({
  personaId: 'coach', responseLength: 'standard', documentContent: `${[ARCHIVE_TURN_MARK, ...marks].join('\n')}\n\n${NOTES}`, rnd: () => 0, ...extra,
});

describe('строки счёта и справки в правиле хода', () => {
  it('без меток типа правило побайтно прежнее', () => {
    expect(archiveAnswerRule('standard', {})).toBe(ARCHIVE_ANSWER_RULE);
    expect(build([]).endsWith(ARCHIVE_ANSWER_RULE)).toBe(true);
    expect(build([])).not.toContain(COUNT_RULE);
    expect(build([])).not.toContain(LOOKUP_RULE);
  });

  it('метка счёта — строка счёта перед строкой о длине', () => {
    const p = build([ARCHIVE_COUNT_MARK]);
    expect(p).toContain(COUNT_RULE);
    expect(p).not.toContain(LOOKUP_RULE);
    expect(p.indexOf(COUNT_RULE)).toBeLessThan(p.lastIndexOf('— Пиши плотно'));
    expect(p.indexOf(COUNT_RULE)).toBeGreaterThan(p.lastIndexOf('ЭТОТ ХОД — ВОПРОС О ЗАПИСЯХ'));
  });

  it('метка справки — строка справки; обе метки — обе строки', () => {
    expect(build([ARCHIVE_LOOKUP_MARK])).toContain(LOOKUP_RULE);
    expect(build([ARCHIVE_LOOKUP_MARK])).not.toContain(COUNT_RULE);
    const both = build([ARCHIVE_COUNT_MARK, ARCHIVE_LOOKUP_MARK]);
    expect(both).toContain(`${COUNT_RULE}\n${LOOKUP_RULE}\n— Пиши плотно`);
  });

  it('длина «кратко»/«объёмно» сохраняется вместе со строками', () => {
    expect(archiveAnswerRule('detailed', { count: true }).endsWith('В конце не больше одного короткого вопроса.')).toBe(true);
    expect(archiveAnswerRule('detailed', { count: true })).toContain('Человек выбрал развёрнутый ответ');
    expect(archiveAnswerRule('short', { lookup: true })).toContain(`${LOOKUP_RULE}\n— Пиши плотно, без вступлений и повторов. Ответ об одном событии, дате, числе или решении — до ~400`);
  });

  it('метки типа без метки хода правила не ставят; редактор и кризис — тоже', () => {
    const p = buildChatSystemPrompt({ personaId: 'coach', responseLength: 'standard', documentContent: `${ARCHIVE_COUNT_MARK}\n\n${NOTES}`, rnd: () => 0 });
    expect(p).not.toContain(COUNT_RULE);
    expect(build([ARCHIVE_COUNT_MARK], { personaId: 'editor' })).not.toContain(COUNT_RULE);
    expect(build([ARCHIVE_COUNT_MARK], { crisis: true })).not.toContain(COUNT_RULE);
  });

  it('в строках нет образцов дат и чисел, которые модель перенесла бы в ответ', () => {
    for (const r of [COUNT_RULE, LOOKUP_RULE]) expect(r).not.toMatch(/\d/);
  });
});
