// Аудит 2026-12-03, область 6, Н-2 (мутация — убрать clearDeviceKey из finishPendingPurges — красный). DY9-1 добавил clearDeviceKey в
// wipeDeviceDataForUid (AuthService.ts:374), обычный выход стирает ключ в
// signOut (:158). Третий вход стирания удалённого аккаунта — доочистка на
// старте по маркеру `jw_pending_purge_<uid>` (main.tsx:14 → bootPurge.ts:10 →
// localDb.ts:1164 processPendingPurges) — ключ сейфа не трогает.
// Сценарий: сервер аккаунт удалил, маркер поставлен (AuthService.ts:341), вкладка
// закрылась во время стирания базы (до :158) → на следующем старте база и
// localStorage стёрты, а запомненный ключ сейфа удалённого аккаунта остаётся в
// `jw-keycache` навсегда.
import { describe, it, expect } from 'vitest';
import { generateDataKey } from '../../../../core/crypto/encrypt';
import { saveDeviceKey, loadDeviceKey } from '../../../../core/crypto/keyVaultCache';
import { finishPendingPurges } from '../bootPurge';

const UID = '00000000-0000-4000-8000-0000000a6002';

describe('А6-Н2: доочистка удалённого аккаунта на старте', () => {
  it('стирает и запомненный ключ сейфа этого аккаунта', async () => {
    await saveDeviceKey(UID, await generateDataKey());
    localStorage.setItem(`jw_pending_purge_${UID}`, '1');
    expect(await loadDeviceKey(UID)).not.toBeNull();

    await finishPendingPurges();

    expect(localStorage.getItem(`jw_pending_purge_${UID}`)).toBeNull(); // доочистка прошла
    expect(await loadDeviceKey(UID)).toBeNull();
  });
});

// Ворота класса: каждый вход стирания данных аккаунта с устройства (снимает ключи
// localStorage этого uid) снимает и запомненный ключ сейфа.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const walk = (d: string, out: string[] = []): string[] => {
  for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p, out); } else if (/\.tsx?$/.test(n) && !/\.test\./.test(n)) out.push(p); }
  return out;
};
describe('ворота: стирание аккаунта на устройстве снимает ключ сейфа', () => {
  it('файлы, зовущие clearAccountScopedStorage(uid), зовут и clearDeviceKey', () => {
    const callers = walk('src').filter(f => !f.endsWith('accountScopedKeys.ts') && /clearAccountScopedStorage\(\w+\)/.test(readFileSync(f, 'utf8')));
    expect(callers.length).toBeGreaterThanOrEqual(2);
    for (const f of callers) {
      const src = readFileSync(f, 'utf8');
      const wipes = (src.match(/clearAccountScopedStorage\(\w+\)/g) ?? []).length;
      const keys = (src.match(/clearDeviceKey\(\w+\)/g) ?? []).length;
      expect(keys, f).toBeGreaterThanOrEqual(wipes);
    }
  });
});
