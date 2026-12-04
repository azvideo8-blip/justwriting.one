// Аудит 03.12-3 Н-1/Н-2: разговор, стёртый на одном устройстве, и живая копия на другом.
// Настоящие провайдер, LocalStoreSyncManager, restoreAIDataFromCloud поверх стенда
// (FaultInterceptor). Тест аудитора (audit-evidence/daily-2026-12-03-37) перенесён в стенд.
// Мутации: забор без слияния надгробия (mergeDialogues) → красный контроль; убрать вызов
// dropDialoguesErasedInCloud → красный 1; возраст надгробия только от deletedAt → красный 2;
// стенд без `payload->>updatedAt` (inMemoryPostgres.columnValue) → красные все (S-34).
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { LifecycleRunner } from '../lifecycleRunner';
import { Device, activateDevice, forgetDevice } from '../harnessDevice';
import { getLocalDb, type AIDialogue } from '../../../core/storage/localDb';
import { LocalStoreSyncManager, _resetReportedForTests } from '../../../core/services/LocalStoreSyncService';
import { restoreAIDataFromCloud } from '../../../features/ai/services/AIRestoreService';
import { resetSyncFlagsForTests } from '../../../core/sync/syncFlags';
import { tombstoneDialogue, TOMBSTONE_TTL_MS } from '../../../core/storage/dialogueMerge';
import { AIDialogueService } from '../../../features/ai/services/AIDialogueService';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.now();

describe('Н-1/Н-2: разговор, стёртый на одном устройстве, и живая копия на другом', () => {
  const runner = new LifecycleRunner();
  const managers = new Map<Device, LocalStoreSyncManager>();
  const managerOf = (dev: Device) => {
    if (!managers.has(dev)) managers.set(dev, new LocalStoreSyncManager());
    return managers.get(dev)!;
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    resetSyncFlagsForTests();
    _resetReportedForTests();
  });
  afterEach(() => { vi.useRealTimers(); runner.teardown(); managers.clear(); forgetDevice(); });

  const dialogue = (text: string, at: number): AIDialogue => ({
    id: 'd1', title: 't', personaId: 'p', personaName: 'P', personaEmoji: '🙂',
    messages: [{ role: 'user', content: text, id: `m-${at}` } as AIDialogue['messages'][number]],
    createdAt: T0 - DAY, updatedAt: at,
  });
  const cloudRows = () => runner.interceptor.postgres.getRows('local_store_records')
    .filter(r => r.store === 'aiDialogues').map(r => [r.key, r.deleted === true]);
  const raw = async (uid: string) => (await getLocalDb(uid)).get('aiDialogues', 'd1');
  const live = async (uid: string) => { const d = await raw(uid); return !!d && !d.deletedAt; };

  /** A и B держат живой разговор d1. */
  async function shared(): Promise<{ A: Device; B: Device; uid: string }> {
    const A = new Device('A'), B = new Device('B');
    activateDevice(A);
    await runner.setup();
    const uid = runner.userId;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    await (await getLocalDb(uid)).put('aiDialogues', dialogue('MARKER_A37_жил', T0 - 1000));
    managerOf(A).scheduleStoreSync('aiDialogues', 'd1');
    expect((await managerOf(A).flushPending()).failed).toBe(0);
    activateDevice(B);
    await restoreAIDataFromCloud(uid, { sinceMs: 0 });
    expect(await live(uid), 'B получила разговор').toBe(true);
    return { A, B, uid };
  }

  /** Кнопка «удалить разговор» на устройстве: надгробие deletedAt + выгрузка головы. */
  async function deleteOn(dev: Device, uid: string, at = Date.now()): Promise<void> {
    activateDevice(dev);
    const db = await getLocalDb(uid);
    const cur = (await db.get('aiDialogues', 'd1'))!;
    await db.put('aiDialogues', tombstoneDialogue(cur, at));
    managerOf(dev).scheduleStoreSync('aiDialogues', 'd1');
    expect((await managerOf(dev).flushPending()).failed).toBe(0);
  }

  it('КОНТРОЛЬ: A удалила (надгробие в голове), B забрала — на B разговора нет', async () => {
    const { A, B, uid } = await shared();
    await deleteOn(A, uid);
    activateDevice(B);
    await restoreAIDataFromCloud(uid, { sinceMs: 0 });
    expect(await live(uid), 'на B разговор всё ещё живой').toBe(false);
  });

  it('1. надгробие убрано уборкой раньше, чем B его забрала, — полный проход B применяет строку-надгробие', async () => {
    const { A, B, uid } = await shared();
    await deleteOn(A, uid);
    // Уборка надгробия (AIDialogueService.list :198-203): запись снята здесь и строкой в облаке.
    activateDevice(A);
    await (await getLocalDb(uid)).delete('aiDialogues', 'd1');
    managerOf(A).scheduleStoreDelete('aiDialogues', 'd1', 'any');
    expect((await managerOf(A).flushPending()).failed).toBe(0);
    expect(cloudRows(), 'в облаке строка-надгробие').toEqual([['d1', true]]);
    activateDevice(B);
    await restoreAIDataFromCloud(uid); // полный проход — суточный
    expect(await live(uid), 'B держит живой разговор, стёртый на A').toBe(false);
  });

  it('2. часы удалившего устройства отстают на 91 день — B разговор не показывает', async () => {
    const { A, B, uid } = await shared();
    // На A часы отстают на 91 день (и в отметке удаления, и в слиянии на A), у сервера — верные.
    const realNow = Date.now.bind(Date);
    runner.interceptor.postgres.serverNow = realNow;
    const skew = vi.spyOn(Date, 'now').mockImplementation(() => realNow() - TOMBSTONE_TTL_MS - DAY);
    try { await deleteOn(A, uid); } finally { skew.mockRestore(); }
    activateDevice(B);
    await restoreAIDataFromCloud(uid, { sinceMs: 0 });
    const afterPull = await raw(uid);
    const listed = (await AIDialogueService.list({ includeArchived: true })).map(d => d.id);
    expect(afterPull?.messages ?? [], 'реплики стёртого разговора остались на B').toEqual([]);
    expect(listed, 'B показывает разговор, удалённый на A').toEqual([]);
  });

  // Мутация: стирать по любому `conflict` (строки нет / жива) → красный 3.
  it('3. разговора в облаке нет вовсе (не выгружен) — полный проход его не трогает', async () => {
    const { B, uid } = await shared();
    activateDevice(B);
    await (await getLocalDb(uid)).put('aiDialogues', { ...dialogue('MARKER_A37_только_здесь', T0), id: 'd2' });
    await restoreAIDataFromCloud(uid);
    expect((await (await getLocalDb(uid)).get('aiDialogues', 'd2'))?.messages.length).toBe(1);
  });

  // Мутация: в catch пробы стирать кандидатов → красный 4.
  it('4. проба надгробия без ответа — копию не трогаем', async () => {
    const { A, B, uid } = await shared();
    await deleteOn(A, uid);
    activateDevice(A);
    await (await getLocalDb(uid)).delete('aiDialogues', 'd1');
    managerOf(A).scheduleStoreDelete('aiDialogues', 'd1', 'any');
    expect((await managerOf(A).flushPending()).failed).toBe(0);
    activateDevice(B);
    const { DataProvider } = await import('../../../core/data');
    const push = vi.spyOn(DataProvider, 'syncPush').mockRejectedValue(new Error('Failed to fetch'));
    const res = await restoreAIDataFromCloud(uid);
    expect(await live(uid), 'сбой пробы принят за «удалено»').toBe(true);
    // Ревью 0.11.37 (хвост): сбой пробы — не чистый полный проход, иначе суточная
    // отметка встаёт и повтор только завтра. Мутация: убрать sectionFailed у пробы → красный.
    expect(res.sectionFailed, 'сбой пробы засчитан как чистый проход').toBe(true);
    expect(res.failed, 'проба — не «запись не загружена»').toBe(0);
    push.mockResolvedValue([]);
    expect((await restoreAIDataFromCloud(uid)).sectionFailed, 'ответ не той длины засчитан как чистый').toBe(true);
    expect(await live(uid)).toBe(true);
  });
});
