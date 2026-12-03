// Аудит 03.12, правило 5, Н-2 (мутация — убрать tombstoneAllDialogueHeads из deleteLocalStoreRecordsByStores — красный): «Удалить все данные ИИ» стирает строки разговоров
// в облаке без надгробия (S-58 обещает удаление разговора только надгробием).
// Устройство, которое ещё держит разговор, при следующем ходе выгружает его
// целиком обратно — «удалено на сервере» отменяется.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded } from '../../crypto/cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../../crypto/encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { getLocalDb } from '../../storage/localDb';
import { LocalStoreSyncService, SUPPORTED_LOCAL_STORES } from '../../services/LocalStoreSyncService';
import { DataProvider } from '../../data';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

const uid = 'user_audit_r5c';
const dialogue = (n: number) => ({
  id: 'dlg-r5c', title: 'MARKER_R5C_TITLE', personaId: 'p', personaName: 'P', personaEmoji: '*',
  createdAt: 1_000, updatedAt: 1_000 + n, schema: 2 as const,
  messages: Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `MARKER_R5C_${i}`, timestamp: 1_000 + i })),
});
const dialogueRows = (ic: FaultInterceptor) =>
  ic.postgres.getRows('local_store_records').filter(r => r.store === 'aiDialogues' && String(r.key).startsWith('dlg-r5c') && r.deleted !== true);

describe('r5c: clear-all AI data vs a dialogue still held by another device', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'c@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    localStorage.setItem(STORAGE_KEYS.AUTO_SYNC_ENABLED(uid), 'true');
    localStorage.setItem('ai_sync_pending_deletes:' + uid, '[]');
    localStorage.setItem('ai_sync_pending_upserts:' + uid, '[]');
    ic.postgres.setRows('local_store_records', []);
    const db = await getLocalDb();
    await db.clear('aiDialogues');
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('after «Удалить все данные ИИ» the next turn on another device does not bring the dialogue back to the server', async () => {
    const db = await getLocalDb();
    // Разговор выгружен (это устройство B — оно его держит).
    await db.put('aiDialogues', dialogue(2) as never);
    LocalStoreSyncService.scheduleStoreSync('aiDialogues', 'dlg-r5c');
    await LocalStoreSyncService.flushPending();
    expect(dialogueRows(ic).length).toBeGreaterThan(0);

    // Устройство A: ровно облачный шаг AccountAISection.tsx:166.
    await DataProvider.deleteLocalStoreRecordsByStores(uid, [...SUPPORTED_LOCAL_STORES]);
    expect(dialogueRows(ic).length).toBe(0);

    // Устройство B дописывает ход в разговор, который у него остался.
    await db.put('aiDialogues', dialogue(4) as never);
    LocalStoreSyncService.scheduleStoreSync('aiDialogues', 'dlg-r5c');
    await LocalStoreSyncService.flushPending();

    expect(dialogueRows(ic).length).toBe(0);
  });
});
