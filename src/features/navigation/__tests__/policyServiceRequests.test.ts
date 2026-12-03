import { describe, it, expect } from 'vitest';
import { PRIVACY_POLICY } from '../pages/legalContent';

// Решение владельца 03.12 (аудит обл. 6, подозрение 4): политика называет служебные
// запросы вслед за вопросом в диалоге (итог разговора, память, выводы) — код их делает.
// A36-4 (владелец 03.12 вечер): ещё название разговора (auto_name), подсказка вопроса
// (follow_up), отбор выводов (pickInsight) и пунктуация диктовки на главной.
// Мутация: убрать предложение или любой из пунктов из политики — красный.
const text = (lang: 'ru' | 'en') => PRIVACY_POLICY[lang].sections.flatMap(s => s.paragraphs).join('\n');

describe('политика называет служебные запросы после вопроса в диалоге', () => {
  it('ru', () => {
    expect(text('ru')).toMatch(/Вслед за вопросом в диалоге могут выполняться служебные запросы.*название и краткий итог разговора.*подсказка следующего вопроса.*памяти собеседника.*отбор и сверка выводов/s);
    expect(text('ru')).toMatch(/по окончании диктовки на главном экране.*знаков препинания/s);
    expect(text('ru')).toMatch(/Без действия пользователя запросы к поставщику не направляются/);
  });
  it('en', () => {
    expect(text('en')).toMatch(/followed by service requests.*title and short summary.*suggested next question.*memory.*selecting and matching insights/s);
    expect(text('en')).toMatch(/finishing dictation on the main screen.*punctuation/s);
    expect(text('en')).toMatch(/No requests are sent to the provider without an action by the user/);
  });
});
