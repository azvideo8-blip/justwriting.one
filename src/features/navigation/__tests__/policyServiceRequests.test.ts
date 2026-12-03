import { describe, it, expect } from 'vitest';
import { PRIVACY_POLICY } from '../pages/legalContent';

// Решение владельца 03.12 (аудит обл. 6, подозрение 4): политика называет служебные
// запросы вслед за вопросом в диалоге (итог разговора, память, выводы) — код их делает.
// Мутация: убрать предложение из политики — красный.
const text = (lang: 'ru' | 'en') => PRIVACY_POLICY[lang].sections.flatMap(s => s.paragraphs).join('\n');

describe('политика называет служебные запросы после вопроса в диалоге', () => {
  it('ru', () => {
    expect(text('ru')).toMatch(/Вслед за вопросом в диалоге могут выполняться служебные запросы.*краткий итог разговора.*памяти собеседника.*сохранёнными выводами/s);
    expect(text('ru')).toMatch(/Без действия пользователя запросы к поставщику не направляются/);
  });
  it('en', () => {
    expect(text('en')).toMatch(/followed by service requests.*summary of the conversation.*memory.*saved insights/s);
    expect(text('en')).toMatch(/No requests are sent to the provider without an action by the user/);
  });
});
