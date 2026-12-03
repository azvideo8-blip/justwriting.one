import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { LifecycleRunner } from '../lifecycleRunner';
import { Device, forgetDevice, activateDevice } from '../harnessDevice';
import { getLocalDb, AIChatMemory } from '../../../core/storage/localDb';
import {
  LocalStoreSyncManager,
  getPendingUpsertKeySet,
  getPendingStoreDeleteKeys,
  getDeadStoreUpserts,
  _resetReportedForTests,
  cloudBaseOf,
  CLOUD_STAMP_FIELD,
  CLOUD_BASE_HASH_FIELD,
} from '../../../core/services/LocalStoreSyncService';
import { fastPull } from '../../../features/ai/hooks/useBackgroundSync';
import { peekPullRewind } from '../../../core/sync/pullRewind';

/**
 * SYS-2 (02.12): стенд двух устройств на быструю полосу 0.11.32–0.11.33.
 *
 * Устройство A — две вкладки (общие IndexedDB и localStorage, своя очередь выгрузки
 * у каждой — как в браузере), устройство B — одна. Забор — боевая `fastPull`: голова
 * изменений `sync_head` (0049), курсор ИИ-данных и запомненная голова в localStorage
 * устройства, общие для его вкладок. «Тычок» — забор на вкладке другого устройства
 * сразу после выгрузки; часть тычков теряется (опрос их подхватит). Обрывы сети —
 * сбой `network_pre` стенда: целиком (устройство вне сети) и посреди забора (голова
 * прочитана, записи — нет).
 *
 * Инварианты:
 * - IH (голова): если запомненная устройством голова равна текущей голове облака,
 *   каждая живая облачная запись есть на устройстве (или ждёт там своей выгрузки /
 *   удаления) — ни одна строка не застряла под запомненной головой;
 * - IC (сходимость): после затишья у каждого устройства те же записи, что в облаке.
 */

const STORE = 'aiChatMemory';
const STEPS = Number(process.env.FAST_LANE_STEPS ?? 60);
const SEEDS = Array.from({ length: Number(process.env.FAST_LANE_SEEDS ?? 200) }, (_, i) => i + 1);

type Tab = { name: string; dev: Device; mgr: LocalStoreSyncManager };

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function memory(id: string, text: string, at: number): AIChatMemory {
  return { id, kind: 'fact', text, sourceDialogueId: 'stand', createdAt: at, updatedAt: at };
}

async function localMemories(uid: string): Promise<Map<string, string>> {
  const db = await getLocalDb(uid);
  const out = new Map<string, string>();
  for (const m of (await db.getAll(STORE)) as AIChatMemory[]) out.set(m.id, m.text);
  return out;
}

describe('SYS-2: быстрая полоса на двух устройствах и двух вкладках', () => {
  const runner = new LifecycleRunner();

  // Пакет 0.11.37 (сид 18 на CI): стенд переключает устройство глобально
  // (activateDevice), а таймер выгрузки (1,5 с) срабатывал на медленной машине, когда
  // активно уже другое устройство, — очередь A уезжала по данным B. В приложении так
  // не бывает. Таймеры стоят; одновременность выгрузки и забора на одном устройстве —
  // явным шагом в случайном сценарии. Мутация: убрать строку — при DEBOUNCE_DELAY_MS = 1
  // краснеет почти каждый сид.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });

  afterEach(() => {
    vi.useRealTimers();
    runner.teardown();
    forgetDevice();
    vi.restoreAllMocks();
  });

  function cloudLive(): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of runner.interceptor.postgres.getRows('local_store_records')) {
      if (r.store !== STORE || r.deleted === true || String(r.key).includes('#')) continue;
      try {
        out.set(String(r.key), String((JSON.parse(String((r.payload as { data?: unknown })?.data ?? '')) as { text?: unknown }).text ?? ''));
      } catch { /* битый ряд стенду не нужен */ }
    }
    return out;
  }

  // SYS-5 (находка SYS-2): удаление записи памяти стирало облачную строку без следа,
  // забор по курсору отсутствие не видит — на другом устройстве удалённый факт жил и
  // уходил ИИ дальше. С 0051 сервер ведёт журнал удалений, забор его применяет.
  it('SYS-5: удалённая на A запись памяти исчезает и на B', async () => {
    const A = new Device('A');
    const B = new Device('B');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    runner.interceptor.syncHeadUserId = uid;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    const mA = new LocalStoreSyncManager();
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'факт', 1_001));
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    // m2 новее: удаление m1 не двигает максимум отметок записей — голову сдвигает
    // только журнал удалений (`del_at`).
    await (await getLocalDb(uid)).put(STORE, memory('m2', 'другой факт', 1_002));
    mA.scheduleStoreSync(STORE, 'm2');
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).has('m1')).toBe(true);
    activateDevice(A);
    const seenA = await (await getLocalDb(uid)).get(STORE, 'm1');
    await (await getLocalDb(uid)).delete(STORE, 'm1');
    mA.scheduleStoreDelete(STORE, 'm1', cloudBaseOf(STORE, seenA));
    await mA.flushPending();
    expect(cloudLive().has('m1')).toBe(false);
    activateDevice(B);
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).has('m1')).toBe(false);
    expect((await localMemories(uid)).has('m2')).toBe(true);
  });

  it('SYS-5: своя неотправленная правка не теряется от удаления на другом устройстве', async () => {
    const A = new Device('A');
    const B = new Device('B');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    runner.interceptor.syncHeadUserId = uid;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    const mA = new LocalStoreSyncManager();
    const mB = new LocalStoreSyncManager();
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'факт', 1_001));
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false);
    // B правит, но выгрузить не успевает.
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'правка B', 1_002));
    mB.scheduleStoreSync(STORE, 'm1');
    activateDevice(A);
    const seenA = await (await getLocalDb(uid)).get(STORE, 'm1');
    await (await getLocalDb(uid)).delete(STORE, 'm1');
    mA.scheduleStoreDelete(STORE, 'm1', cloudBaseOf(STORE, seenA));
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).get('m1')).toBe('правка B');
  });

  // SYS-5 (часть 1): удаление несёт версию, которую устройство видело. A правит
  // запись, B её удаляет, не увидев правки: правка A остаётся в облаке, удаление B ей
  // уступает, и B забирает правку обратно (заявка на перечитку — голова облака не
  // изменилась). Мутации: слепое удаление → облако теряет правку A; без заявки → B
  // запись не возвращает.
  it('SYS-5: удаление уступает правке, которую устройство не видело', async () => {
    const A = new Device('A');
    const B = new Device('B');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    runner.interceptor.syncHeadUserId = uid;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    const mA = new LocalStoreSyncManager();
    const mB = new LocalStoreSyncManager();
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'факт', 1_001));
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).get('m1')).toBe('факт');
    activateDevice(A);
    await (await getLocalDb(uid)).put(STORE, { ...(await (await getLocalDb(uid)).get(STORE, 'm1'))!, text: 'уточнённый факт', updatedAt: 1_002 });
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    activateDevice(B);
    const seenB = await (await getLocalDb(uid)).get(STORE, 'm1');
    await (await getLocalDb(uid)).delete(STORE, 'm1');
    mB.scheduleStoreDelete(STORE, 'm1', cloudBaseOf(STORE, seenB));
    await mB.flushPending();
    expect(cloudLive().get('m1')).toBe('уточнённый факт');
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).get('m1')).toBe('уточнённый факт');
  });

  // Заявка на перечитку нужна, когда забор уже прошёл мимо чужой версии: B держал свою
  // неотправленную правку (T-8: она не проигрывает), курсор и голова ушли вперёд. После
  // уступившего удаления голова облака та же — без заявки B запись не вернёт никогда.
  it('SYS-5: уступившее удаление возвращает запись, мимо которой забор уже прошёл', async () => {
    const A = new Device('A');
    const B = new Device('B');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    runner.interceptor.syncHeadUserId = uid;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    const mA = new LocalStoreSyncManager();
    const mB = new LocalStoreSyncManager();
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'факт', 1_001));
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false);
    // B правит, не отправляя.
    await (await getLocalDb(uid)).put(STORE, { ...(await (await getLocalDb(uid)).get(STORE, 'm1'))!, text: 'правка B', updatedAt: 1_002 });
    mB.scheduleStoreSync(STORE, 'm1');
    activateDevice(A);
    await (await getLocalDb(uid)).put(STORE, { ...(await (await getLocalDb(uid)).get(STORE, 'm1'))!, text: 'правка A', updatedAt: 1_003 });
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    activateDevice(B);
    await fastPull(uid, true, false); // своя правка не проигрывает; курсор и голова — вперёд
    expect((await localMemories(uid)).get('m1')).toBe('правка B');
    const seenB = await (await getLocalDb(uid)).get(STORE, 'm1');
    await (await getLocalDb(uid)).delete(STORE, 'm1');
    mB.scheduleStoreDelete(STORE, 'm1', cloudBaseOf(STORE, seenB));
    await mB.flushPending();
    expect(cloudLive().get('m1')).toBe('правка A');
    await fastPull(uid, true, false);
    expect((await localMemories(uid)).get('m1')).toBe('правка A');
  });

  // SYS-5 (ревью): запись, синхронизированная до серверных отметок, своей отметки не
  // несёт. Удаление по просьбе человека сверяет содержимое: в облаке та же версия —
  // удаляется (иначе удалённый факт возвращался бы без всякой чужой правки).
  it('SYS-5: запись без отметки удаляется, если в облаке то же содержимое', async () => {
    const A = new Device('A');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    A.storage.set('auto_sync_enabled', 'true');
    const mA = new LocalStoreSyncManager();
    await (await getLocalDb(uid)).put(STORE, memory('m1', 'старый факт', 1_001));
    mA.scheduleStoreSync(STORE, 'm1');
    await mA.flushPending();
    const db = await getLocalDb(uid);
    const legacy = { ...(await db.get(STORE, 'm1'))! } as Record<string, unknown>;
    delete legacy[CLOUD_STAMP_FIELD];
    delete legacy[CLOUD_BASE_HASH_FIELD];
    await db.put(STORE, legacy as never);
    await db.delete(STORE, 'm1');
    mA.scheduleStoreDelete(STORE, 'm1', cloudBaseOf(STORE, legacy));
    await mA.flushPending();
    expect(cloudLive().has('m1')).toBe(false);
  });

  it.each(SEEDS)('случайный сценарий, seed %i', async (seed) => {
    const r = rng(seed);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
    const A = new Device('A');
    const B = new Device('B');
    activateDevice(A);
    await runner.setup();
    _resetReportedForTests();
    const uid = runner.userId;
    runner.interceptor.syncHeadUserId = uid;
    for (const dev of [A, B]) dev.storage.set('auto_sync_enabled', 'true');
    const tabs: Tab[] = [
      { name: 'A1', dev: A, mgr: new LocalStoreSyncManager() },
      { name: 'A2', dev: A, mgr: new LocalStoreSyncManager() },
      { name: 'B1', dev: B, mgr: new LocalStoreSyncManager() },
    ];
    const offline = new Map<Device, boolean>([[A, false], [B, false]]);
    const switchTo = (tab: Tab) => {
      activateDevice(tab.dev);
      const off = offline.get(tab.dev)!;
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !off });
      if (off) { runner.interceptor.setStep('device_b_edit'); runner.interceptor.armFault('network_pre', 'device_b_edit'); }
      else { runner.interceptor.clearArmedFault(); runner.interceptor.setStep('initial_write'); }
    };
    const log: string[] = [];
    // Как в приложении: номер записи — uuid, удалённый номер заново не создаётся.
    // Правка — существующей записи (на этом устройстве), создание — с новым номером.
    let n = 0;
    let nextId = 0;

    // IH: запомненная голова == голова облака → каждая живая облачная запись здесь
    // (или ждёт выгрузки/удаления этого устройства).
    const checkHead = async (tab: Tab) => {
      if (offline.get(tab.dev)) return;
      const seen = localStorage.getItem(`sync_head_seen_${uid}`);
      const head = JSON.stringify(runner.interceptor.postgres.syncHead(uid));
      if (seen !== head) return;
      // SYS-5: удаление уступило чужой версии и попросило перечитать — устройство знает,
      // что голова не полна; заявка исполняется следующим чистым забором (IC это держит).
      if (peekPullRewind(uid) !== null) return;
      const local = await localMemories(uid);
      const pendingUp = getPendingUpsertKeySet(uid) ?? new Set<string>();
      const pendingDel = getPendingStoreDeleteKeys(uid) ?? new Set<string>();
      for (const [key] of cloudLive()) {
        const k = `${STORE}:${key}`;
        expect(local.has(key) || pendingUp.has(k) || pendingDel.has(k),
          `IH: ${tab.name} запомнил голову облака, но записи ${key} нет\n${log.join('\n')}`).toBe(true);
      }
    };

    // Забор на вкладке; midFail — обрыв посреди: голова прочитана, записи — нет.
    // Такой забор не чистый, голову запоминать нельзя.
    const pullOn = async (tab: Tab, countHolds: boolean, midFail: boolean) => {
      if (midFail) { runner.interceptor.setStep('device_b_edit'); runner.interceptor.armFault('network_pre', 'device_b_edit', 'local_store_records'); }
      try { await fastPull(uid, true, countHolds); } finally { if (midFail) switchTo(tab); }
    };

    for (let step = 0; step < STEPS; step++) {
      const tab = pick(tabs);
      switchTo(tab);
      const x = r();
      try {
        if (x < 0.30) {
          const existing = [...(await localMemories(uid)).keys()];
          const id = existing.length > 0 && r() < 0.5 ? pick(existing) : `m${++nextId}`;
          const text = `${tab.name}-${seed}-${++n}`;
          await (await getLocalDb(uid)).put(STORE, memory(id, text, 1_000 + n));
          tab.mgr.scheduleStoreSync(STORE, id);
          log.push(`${tab.name} write ${id}=${text}`);
        } else if (x < 0.38) {
          const existing = [...(await localMemories(uid)).keys()];
          if (existing.length === 0) continue;
          const id = pick(existing);
          const seen = await (await getLocalDb(uid)).get(STORE, id);
          await (await getLocalDb(uid)).delete(STORE, id);
          tab.mgr.scheduleStoreDelete(STORE, id, cloudBaseOf(STORE, seen));
          log.push(`${tab.name} delete ${id}`);
        } else if (x < 0.55) {
          await tab.mgr.flushPending();
          log.push(`${tab.name}${offline.get(tab.dev) ? '(off)' : ''} flush`);
        } else if (x < 0.75) {
          const midFail = !offline.get(tab.dev) && r() < 0.25;
          const countHolds = r() < 0.3;
          // Таймер выгрузки этой вкладки сработал посреди забора (то, что стенд раньше
          // ловил случайно и не на том устройстве).
          const withFlush = r() < 0.3;
          if (withFlush) await Promise.all([tab.mgr.flushPending(), pullOn(tab, countHolds, midFail)]);
          else await pullOn(tab, countHolds, midFail);
          log.push(`${tab.name}${offline.get(tab.dev) ? '(off)' : ''} tick${withFlush ? ' + flush' : ''}${midFail ? ' (обрыв посреди)' : ''}`);
          await checkHead(tab);
        } else if (x < 0.90) {
          await tab.mgr.flushPending();
          const other = pick(tabs.filter(t => t.dev !== tab.dev));
          if (r() < 0.7) {
            switchTo(other);
            const midFail = !offline.get(other.dev) && r() < 0.5;
            await pullOn(other, false, midFail);
            log.push(`${tab.name} flush → poke ${other.name}${midFail ? ' (обрыв посреди)' : ''}`);
            await checkHead(other);
          } else {
            log.push(`${tab.name} flush → poke lost`);
          }
        } else {
          offline.set(tab.dev, !offline.get(tab.dev));
          log.push(`${tab.dev.name} ${offline.get(tab.dev) ? 'goes offline' : 'back online'}`);
        }
      } catch (e) {
        // Нарушение инварианта — падение прогона, а не «вкладка бросила ошибку».
        if ((e as Error).name === 'AssertionError') throw e;
        log.push(`${tab.name} threw: ${(e as Error).message}`);
      }
    }

    // Затишье: сеть у всех, каждая вкладка досылает своё, каждое устройство забирает.
    offline.set(A, false);
    offline.set(B, false);
    for (let round = 0; round < 3; round++) {
      for (const tab of tabs) { switchTo(tab); await tab.mgr.flushPending(); }
      for (const tab of [tabs[0]!, tabs[2]!]) {
        switchTo(tab);
        await fastPull(uid, true, true);
        await checkHead(tab);
      }
    }
    const cloud = cloudLive();
    for (const tab of [tabs[0]!, tabs[2]!]) {
      switchTo(tab);
      const local = await localMemories(uid);
      // S0-1 (так задумано): правка, наткнувшаяся на чужую правку той же записи, не
      // перетирает её и остаётся своей копией — но только честно неотправленной
      // (ждёт выгрузки или в списке «не отправлено»). Иное расхождение значения — баг.
      const unsent = new Set([
        ...(getPendingUpsertKeySet(uid) ?? []),
        ...getDeadStoreUpserts(uid).map(d => `${d.store}:${d.key}`),
      ]);
      const view = Object.fromEntries([...local]
        // Своя неотправленная правка удалённой на другом устройстве записи тоже
        // остаётся (журнал удалений её не трогает) — то же правило S0-1.
        .filter(([k]) => cloud.has(k) || !unsent.has(`${STORE}:${k}`))
        .map(([k, v]) => [k, cloud.has(k) && v !== cloud.get(k) && unsent.has(`${STORE}:${k}`) ? cloud.get(k)! : v]));
      expect(view, `IC: ${tab.dev.name} разошёлся с облаком\n${log.join('\n')}`)
        .toEqual(Object.fromEntries(cloud));
    }
  }, 60_000);
});
