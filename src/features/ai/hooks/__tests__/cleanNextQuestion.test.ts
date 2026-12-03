// Владелец 03.12: подсказка-вопрос из ответа модели — одна строка без кавычек;
// пустое или слишком длинное — подсказки нет (не мусор в строке ввода).
import { describe, it, expect } from 'vitest';
import { cleanNextQuestion } from '../useAIPageData';

describe('cleanNextQuestion', () => {
  it('снимает кавычки и берёт первую строку', () => {
    expect(cleanNextQuestion('«Почему это задело именно сейчас?»\nпояснение')).toBe('Почему это задело именно сейчас?');
  });
  it('пусто или простыня — null', () => {
    expect(cleanNextQuestion('  ')).toBeNull();
    expect(cleanNextQuestion('а'.repeat(200))).toBeNull();
  });
});
