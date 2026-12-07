// Аудит 03.12 обл. 7 (подозрение 3): журнал не прочитался — «+1» к серии не обещаем.
// Мутация: снять проверку journalKnown — красный.
import { describe, it, expect } from 'vitest';
import { streakForFinish } from '../WritingSessionContext';
import type { Session } from '../../../../types';

describe('streakForFinish', () => {
  it('журнал не прочитан — без «+1»', () => expect(streakForFinish(4, [], true, false)).toBe(4));
  it('WD-1: дни письма неизвестны — числа нет', () => expect(streakForFinish(4, null, true, true)).toBeNull());
  it('КОНТРОЛЬ: журнал прочитан, сегодня сессии нет — «+1»', () => expect(streakForFinish(4, [], true, true)).toBe(5));
  it('КОНТРОЛЬ: сессия сегодня уже есть — без «+1»', () => expect(streakForFinish(4, [{ id: 'n', sessionStartTime: Date.now() } as Session], true, true)).toBe(4));
});
