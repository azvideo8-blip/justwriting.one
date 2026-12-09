// К39-1 (случай #39): ход версий у ТА снимал язык голосов («без терминов»), и дальше
// модель держалась истории без Родителя, Ребёнка и Взрослого. Стенд К29, TA39 ×3:
// термины на ходах 3–6 — 1 из 12 → 9 из 12. Синтетика.
// Мутации: hypothesisRuleFor без замены — красный ТА; замена без проверки персоны —
// красный «у группы прежнее»; taPartNamed всегда 1 — красный «нет части».
import { describe, it, expect } from 'vitest';
import { buildChatSystemPrompt, assembleChatPromptParams } from '../buildChatPrompt';
import { HYPOTHESIS_LIGHT_MARK, HYPOTHESIS_RULE, HYPOTHESIS_RULE_DIRECT, HYPOTHESIS_RULE_LIGHT, hypothesisRuleFor } from '../hypothesisRule';
import { taPartNamed } from '../taRule';

const NOTE = '[#local_n1 · 20261209]\n[Прикреплена заметка: "Синтетика"]\nНа планёрке снова промолчала, хотя идея была.';
const build = (personaId: string) => buildChatSystemPrompt(assembleChatPromptParams({
  personaId, messages: [{ role: 'user', content: 'Разбери.' }, { role: 'assistant', content: 'Разбор.' }, { role: 'user', content: 'Какие могут быть гипотезы?' }],
  documentContent: `${NOTE}\n\n${HYPOTHESIS_LIGHT_MARK}`, noteScope: { mode: 'note', title: 'Синтетика', date: '9 декабря 2026 г.' },
}));

describe('К39-1: версии у ТА — через голоса', () => {
  it('все три правила гипотез у ТА называют голос и теряют «без терминов»', () => {
    for (const rule of [HYPOTHESIS_RULE, HYPOTHESIS_RULE_DIRECT, HYPOTHESIS_RULE_LIGHT]) {
      const ta = hypothesisRuleFor(rule, 'ta');
      expect(ta).toContain('какой голос в ней звучит — Родитель, Ребёнок или Взрослый');
      expect(ta.toLowerCase()).not.toContain('без терминов');
    }
  });

  it('промпт хода версий: у ТА — голоса, у группы — правило побайтно прежнее', () => {
    expect(build('ta')).toContain('какой голос в ней звучит');
    const cbt = build('cbt');
    expect(cbt).toContain(HYPOTHESIS_RULE_LIGHT);
    expect(cbt).not.toContain('какой голос в ней звучит');
  });

  it('счётчик ta_part: часть названа — 1, нет — 0', () => {
    expect(taPartNamed('Похоже, здесь звучит Родитель, который бережёт от смеха.')).toBe(1);
    expect(taPartNamed('Та часть тебя, что сжимается, просит паузы.')).toBe(1);
    expect(taPartNamed('Похоже, страх связан с реакцией других, а не с идеей.')).toBe(0);
    // Ревью 0.11.47: настоящие родители и дети — не части.
    expect(taPartNamed('Твои родители ждали многого, а ребёнок у тебя сейчас болеет.')).toBe(0);
  });
});
