// Дейлик 04.12 (подозрение 2): подметание аккаунта сносило всё, что не настройка
// устройства и не ключ другого аккаунта по форме, — в том числе сохранённую сессию
// supabase-js `sb-<ref>-auth-token`. Предложение «стереть данные потерянной сессии»
// (lostSessionWipe → wipeDeviceDataForUid) после 10-секундного таймаута входа
// разлогинивало человека, вошедшего тем временем в соседней вкладке.
// Мутация: снять проверку владельца токена в clearAccountScopedStorage → красный.
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAccountScopedStorage } from '../services/accountScopedKeys';

const TOKEN = 'sb-d04-auth-token';

beforeEach(() => localStorage.clear());

describe('подметание и сохранённая сессия', () => {
  it('сессия другого аккаунта остаётся', () => {
    localStorage.setItem(TOKEN, JSON.stringify({ user: { id: 'u_X' } }));
    clearAccountScopedStorage('u_A');
    expect(localStorage.getItem(TOKEN), 'стирание A разлогинило X').not.toBeNull();
  });

  it('КОНТРОЛЬ: сессия самого стираемого аккаунта уходит', () => {
    localStorage.setItem(TOKEN, JSON.stringify({ user: { id: 'u_A' } }));
    clearAccountScopedStorage('u_A');
    expect(localStorage.getItem(TOKEN)).toBeNull();
  });

  // Ревью 0.11.37. Мутация: `if (owner && …)` → `if (owner !== uid)` → красный.
  it('нечитаемая сессия подметается, а не бережётся как «чужая»', () => {
    localStorage.setItem(TOKEN, '{битый');
    clearAccountScopedStorage('u_A');
    expect(localStorage.getItem(TOKEN)).toBeNull();
  });
});
