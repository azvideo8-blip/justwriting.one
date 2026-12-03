// Аудит 03.12-3 Н-6: журнал активности один на браузер. Чистился только в signOut, а
// «Стереть данные», доочистка на старте и смена аккаунта во вкладке (обрыв сессии, вход
// в соседней, ссылка сброса пароля) снимали ключ или не трогали журнал вовсе — стор
// держал записи в памяти, и первая же новая запись возвращала записи прежнего аккаунта.
// Мутации: убрать clearLog из clearAccountScopedStorage → красный первый; из
// reloadForAccountChange → красный второй; снятие error_log_v1 из clearLog → третий.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'activity_log_v1';

async function fresh() {
  vi.resetModules();
  const store = await import('../../../shared/activity/useActivityLogStore');
  return { log: store.useActivityLogStore };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Н-6: записи прежнего аккаунта не возвращаются в журнал', () => {
  it('«Стереть данные» (clearAccountScopedStorage) без перезагрузки', async () => {
    const { log } = await fresh();
    const { clearAccountScopedStorage } = await import('../../../features/auth/services/accountScopedKeys');
    log.getState().addActivity('MARKER_A', { action: 'a37' }, 'info', 'sync');
    clearAccountScopedStorage('uid-A');
    log.getState().addActivity('запись B', { action: 'a37' }, 'info', 'sync');
    expect(localStorage.getItem(KEY) ?? '').not.toContain('MARKER_A');
  });

  it('смена аккаунта во вкладке (reloadForAccountChange)', async () => {
    const { log } = await fresh();
    const reload = await import('../accountReload');
    log.getState().addActivity('MARKER_A', { action: 'a37' }, 'info', 'sync');
    const done = reload.reloadForAccountChange();
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(localStorage.getItem(KEY) ?? '').not.toContain('MARKER_A');
    expect(log.getState().entries.some(e => e.message === 'MARKER_A')).toBe(false);
  });

  it('прежний ключ error_log_v1 не всплывает после очистки', async () => {
    localStorage.setItem('error_log_v1', JSON.stringify([{ id: 'x', time: 1, message: 'MARKER_OLD' }]));
    const { log } = await fresh();
    log.getState().clearLog();
    const again = await fresh();
    expect(again.log.getState().entries.some(e => e.message === 'MARKER_OLD')).toBe(false);
  });
});
