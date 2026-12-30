// 0.11.63: политика говорит о распознавании речи на устройстве — звук не
// передаётся, пунктуации через ИИ нет; прежний путь через службу браузера
// описан как «в остальных случаях». Мутация: вернуть абзац 0.11.62 → P1 красный.
import { describe, it, expect } from 'vitest';
import { PRIVACY_POLICY } from '../pages/legalContent';

const all = (doc: { paragraphs: string[] }[]) => doc.flatMap(s => s.paragraphs).join(' ');

describe('политика: диктовка на устройстве', () => {
  it('P1: ru и en описывают оба способа, на устройстве — без передачи и без ИИ', () => {
    const ru = all(PRIVACY_POLICY.ru.sections);
    expect(ru).toContain('аудиозапись обрабатывается на устройстве пользователя и никуда не передаётся');
    expect(ru).toContain('поставщику услуг искусственного интеллекта распознанный текст не направляется');
    expect(ru).toContain('В остальных случаях аудиозапись передаётся в службу распознавания речи разработчика браузера');
    const en = all(PRIVACY_POLICY.en.sections);
    expect(en).toContain('the audio is processed on the user’s device and is not transmitted anywhere');
    expect(en).toContain('Otherwise, audio is transmitted to the speech recognition service');
  });
});
