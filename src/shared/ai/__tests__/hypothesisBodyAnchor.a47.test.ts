// Дейлик 09.12-3 (Н-4): «тело и день» проверялось по всему documentContent вместе с опорами
// других дней. Мутация: снять split по HYPOTHESIS_TURN_MARK в buildChatPrompt — красный.
import { describe, it, expect } from 'vitest';
import { assembleChatPromptParams, buildChatSystemPrompt } from '@/shared/ai/buildChatPrompt';
import { HYPOTHESIS_DIRECT_MARK, HYPOTHESIS_TURN_MARK } from '@/shared/ai/hypothesisRule';

const build = (anchor: string) => buildChatSystemPrompt({
  ...assembleChatPromptParams({
    personaId: 'ta', messages: [{ role: 'user', content: 'приведи несколько гипотез' }],
    documentContent: `[#own · 20261119]\nДень бодрый, много сделала, вечером гуляла.\n\n${HYPOTHESIS_TURN_MARK}\n${HYPOTHESIS_DIRECT_MARK}\n\n[#a · 2026-03-01]\nЗаметка 1: "Март"\n${anchor}\n\n[#b · 2026-05-02]\nЗаметка 2: "Май"\nОпять отложила разговор.`,
    noteScope: { mode: 'note' as const, title: 'Синтетика', date: '2026-11-19' },
  }),
  rnd: () => 0,
});

describe('аудит 0.11.47: тело и день — по записи дня, не по опорам', () => {
  it('усталость только в опоре другого дня — строки нет', () => {
    expect(build('Сегодня не выспалась, весь день разбита.')).not.toContain('ТЕЛО И ДЕНЬ');
  });
});

describe('тело и день: усталость в самой записи по-прежнему ставит строку', () => {
  it('усталость в записи дня — строка есть', () => {
    const p = buildChatSystemPrompt({
      ...assembleChatPromptParams({
        personaId: 'ta', messages: [{ role: 'user', content: 'приведи несколько гипотез' }],
        documentContent: `[#own · 20261119]\nСегодня не выспалась, весь день разбита.\n\n${HYPOTHESIS_TURN_MARK}\n${HYPOTHESIS_DIRECT_MARK}\n\n[#a · 2026-03-01]\nЗаметка 1: "Март"\nБодрый день.`,
        noteScope: { mode: 'note' as const, title: 'Синтетика', date: '2026-11-19' },
      }),
      rnd: () => 0,
    });
    expect(p).toContain('ТЕЛО И ДЕНЬ');
  });
});

// Дейлик 10.12 (Н-4): прямой ход гипотез без приложенной записи — до метки выдача поиска
// других дней, «этого дня» нет. Мутация: снять `strictNote` в условии строки — красный.
describe('тело и день: без приложенной записи строки нет', () => {
  it('усталость в выдаче поиска другого дня — строки нет', () => {
    const p = buildChatSystemPrompt({
      ...assembleChatPromptParams({
        personaId: 'ta', messages: [{ role: 'user', content: 'приведи несколько гипотез, почему я откладываю' }],
        documentContent: `[#s1 · 2026-03-01]\nЗаметка: "Март"\nСегодня не выспалась, весь день разбита.\n\n${HYPOTHESIS_TURN_MARK}\n${HYPOTHESIS_DIRECT_MARK}\n\n[#b · 2026-05-02]\nЗаметка 2: "Май"\nОпять отложила разговор.`,
      }),
      rnd: () => 0,
    });
    expect(p).not.toContain('ТЕЛО И ДЕНЬ');
  });
});
