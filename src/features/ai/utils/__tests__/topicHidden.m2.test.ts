import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { prepareApiMessages, HIDDEN_ANSWER_PLACEHOLDER } from '../aiChatTransport';
import { topicHidden, hiddenNoteIdsFromDocs } from '../hiddenNoteIds';
import { withTopic } from '../../services/insightCapture';

// Аудит безопасности 02.12 (M-2): заметка-тема диалога скрыта — ответы о ней не
// уходят модели, даже без ссылки `[#id]`. Мутация: убрать `opts?.topicHidden` в
// prepareApiMessages → первый тест красный; убрать проверку темы в любом пути →
// ворота ниже красные.
describe('M-2: скрытая тема диалога', () => {
  const docs = [
    { id: 'local_a', uuid: 'uuid-a', excludedFromAI: true },
    { id: 'local_b', uuid: 'uuid-b' },
  ];
  const hidden = hiddenNoteIdsFromDocs(docs as never);

  it('ответ без ссылки на скрытую тему уходит заглушкой', () => {
    const msgs = [
      { role: 'user' as const, content: 'вопрос', type: 'chat' as const },
      { role: 'assistant' as const, content: 'пересказ темы без ссылки', type: 'chat' as const },
      { role: 'user' as const, content: 'ещё вопрос', type: 'chat' as const },
    ];
    expect(prepareApiMessages(msgs, { topicHidden: true })[1]!.content).toBe(HIDDEN_ANSWER_PLACEHOLDER);
    expect(prepareApiMessages(msgs, { topicHidden: false })[1]!.content).toBe('пересказ темы без ссылки');
  });

  it('тема — по uuid, иначе по местному номеру; темы нет — не скрыто', () => {
    expect(topicHidden({ documentUuid: 'uuid-a' }, hidden)).toBe(true);
    expect(topicHidden({ documentId: 'local_a' }, hidden)).toBe(true);
    expect(topicHidden({ documentUuid: 'uuid-b', documentId: 'local_b' }, hidden)).toBe(false);
    expect(topicHidden({}, hidden)).toBe(false);
  });

  it('тема — источник вывода', () => {
    expect(withTopic(['n1'], { documentUuid: 'uuid-b' })).toEqual(['n1', 'uuid-b']);
    expect(withTopic(['uuid-b'], { documentUuid: 'uuid-b' })).toEqual(['uuid-b']);
    expect(withTopic([], null)).toEqual([]);
  });

  // Ворота класса: каждый путь, где ответы диалога уходят модели или становятся
  // выводом, учитывает тему. Новый путь без topicHidden — красный.
  it('пути «ответы диалога → модель/вывод» учитывают тему', () => {
    const walk = (d: string, out: string[] = []): string[] => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p, out); }
        else if (/\.tsx?$/.test(n)) out.push(p);
      }
      return out;
    };
    const sinks = /prepareApiMessages\(|\.pickInsight\(|dialogueSummary\b/;
    const offenders = walk('src')
      .filter(f => !f.endsWith('aiChatTransport.ts') && !f.endsWith('AIService.ts') && !f.includes('systemTaskPrompts'))
      .filter(f => sinks.test(readFileSync(f, 'utf8')))
      .filter(f => !/topicHidden/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
