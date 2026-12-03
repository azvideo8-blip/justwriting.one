// Мутация: вернуть слепой writeCloudDates в saveFrozenDates — красный.
// Аудит 03.12, правило 5, Н-2: заморозка серии пишется в облако слепым upsert
// локального набора — заморозка, взятая на другом устройстве, из облака стирается.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded, maybeDecrypt, maybeEncrypt } from '../../crypto/cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../../crypto/encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { saveFrozenDates, syncStreakFreezesWithCloud } from '../streakFreeze';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';
import { DataProvider } from '../../data';

const uid = 'user_audit_r5b';

async function cloudDates(ic: FaultInterceptor): Promise<string[]> {
  const r = ic.postgres.getRows('local_store_records').find(x => x.store === 'streak_freezes' && x.key === 'dates');
  if (!r) return [];
  const dec = await maybeDecrypt(r.payload as Record<string, unknown>, ['data'], []);
  return JSON.parse(String(dec.data));
}

describe('r5b: streak freeze cloud write', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'b@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    localStorage.setItem(STORAGE_KEYS.AUTO_SYNC_ENABLED(uid), 'true');
    // Устройство A уже взяло заморозку в октябре — она в облаке.
    const payload = await maybeEncrypt({ data: JSON.stringify(['2026-10-10']), updatedAt: 1 }, ['data'], [], uid);
    ic.postgres.setRows('local_store_records', [{ user_id: uid, store: 'streak_freezes', key: 'dates', payload, deleted: false }]);
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('device B taking a November freeze keeps device A\'s October freeze in the cloud', async () => {
    // Путь useProfileStats.ts:164-172: сверка с облаком, затем consumeStreakFreezes → saveFrozenDates.
    // Чтение сверки не прошло (429/5xx) — syncStreakFreezesWithCloud глотает отказ и отдаёт локальный набор.
    vi.spyOn(DataProvider, 'getLocalStoreRecord').mockRejectedValueOnce(new Error('503 Service Unavailable'));
    await syncStreakFreezesWithCloud(uid);
    // Устройство B (локально пусто) берёт заморозку ноября — consumeStreakFreezes пишет свой набор.
    saveFrozenDates(new Set(['2026-11-15']), uid);
    await vi.waitFor(async () => expect(await cloudDates(ic)).toContain('2026-11-15'));
    expect(await cloudDates(ic)).toContain('2026-10-10');
  });

  it('control: the explicit sync pass unions both sets', async () => {
    localStorage.setItem(STORAGE_KEYS.STREAK_FREEZES(uid), JSON.stringify(['2026-11-15']));
    await syncStreakFreezesWithCloud(uid);
    expect((await cloudDates(ic)).sort()).toEqual(['2026-10-10', '2026-11-15']);
  });

  // Аудит 03.12-3 Н-7: ветку «сбой чтения — записи нет» не держал ни один тест.
  // Мутация: `readCloudDates(userId).catch(() => null)` в streakFreeze.ts → красный.
  it('сбой чтения облака — запись не идёт, облако и местный набор не меняются', async () => {
    localStorage.setItem(STORAGE_KEYS.STREAK_FREEZES(uid), JSON.stringify(['2026-11-15']));
    vi.spyOn(DataProvider, 'getLocalStoreRecord').mockRejectedValueOnce(new Error('503 Service Unavailable'));
    const save = vi.spyOn(DataProvider, 'saveLocalStoreRecord');
    const out = await syncStreakFreezesWithCloud(uid);
    expect(save).not.toHaveBeenCalled();
    expect([...out]).toEqual(['2026-11-15']);
    expect(await cloudDates(ic)).toEqual(['2026-10-10']);
  });
});
