import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

/**
 * 0054 (решение владельца 03.12): «Удалить все данные ИИ» на другом устройстве.
 * Здесь — устройство B: увидело в голове новую отметку — стёрло свои сводки и
 * векторы, сняло «разобрана», поставило перечитку с начала; та же отметка второй
 * раз ничего не стирает; нет ответа — «не сверено», а не «стирать нечего».
 * Ручная выгрузка без сверки не идёт.
 *
 * Мутации: убрать стирание в applyAiWipeMark → красный 1; не сравнивать с увиденной
 * → красный 2; вернуть true на сбое чтения головы → красный 3; убрать сверку в
 * syncAllDerivedData → красный 4; стирать на B только сводки и векторы (как до ревью
 * 03.12, M2) → красный 5; убрать перечитку записи в цикле выгрузки (M1) → красный 6; не передавать
 * страж в saveSummaryToCloud (аудит 13.12, подозрение 2) → красный 7.
 */

const h = vi.hoisted(() => ({ head: vi.fn(), saveSummary: vi.fn(), onEncrypt: undefined as undefined | (() => Promise<void>) }));
vi.mock('../../../../core/sync/syncHead', () => ({ fetchSyncHead: (...a: unknown[]) => h.head(...a) }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: UID }) }));
vi.mock('../../../../core/crypto/cryptoHelpers', () => ({
  maybeEncrypt: async (p: Record<string, unknown>) => { await h.onEncrypt?.(); return p; },
  maybeDecrypt: async (p: Record<string, unknown>) => p,
  getEncryptionEnabled: () => false,
  DecryptionError: class extends Error {},
}));
vi.mock('../../../../core/crypto/encrypt', () => ({ getSessionKey: () => null }));
vi.mock('../../../../core/data', () => ({
  DataProvider: {
    saveSummary: (...a: unknown[]) => h.saveSummary(...a),
    listTombstonedDocumentUuids: async () => [],
  },
}));

const UID = 'u_wipe';
const { getLocalDb } = await import('../../../../core/storage/localDb');
const { applyAiWipeMark } = await import('../aiWipeMark');
const { peekPullRewind, clearPullRewind } = await import('../../../../core/sync/pullRewind');
const { AIDerivedDataSyncService } = await import('../AIDerivedDataSyncService');

const MARK = '2026-12-03T12:00:00.123456+00:00';
const head = (wipedAt: string | null) => JSON.stringify({ rev: 3, wiped_at: wipedAt });

async function seed() {
  const db = await getLocalDb(UID);
  await db.put('documents', { id: 'n1', uuid: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', aiProcessed: true } as never);
  await db.put('aiSummaries', { documentId: 'n1', summary: 'синтетика' } as never);
  await db.put('aiEmbeddings', { documentId: 'n1', vector: [0.1] } as never);
  return db;
}

describe('отметка «данные ИИ стёрты» на другом устройстве (0054)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    h.onEncrypt = undefined;
    localStorage.clear();
    const db = await getLocalDb(UID);
    for (const s of ['documents', 'aiSummaries', 'aiEmbeddings', 'aiPortrait', 'aiChatMemory'] as const) await db.clear(s);
  });

  it('1. новая отметка: сводки и векторы стёрты, «разобрана» снята, перечитка с начала', async () => {
    const db = await seed();
    await expect(applyAiWipeMark(UID, head(MARK))).resolves.toBe(true);
    expect(await db.count('aiSummaries')).toBe(0);
    expect(await db.count('aiEmbeddings')).toBe(0);
    expect((await db.get('documents', 'n1') as { aiProcessed?: boolean }).aiProcessed).toBe(false);
    expect(peekPullRewind(UID)).toBe(0);
  });

  it('2. та же отметка второй раз ничего не стирает (разбор после стирания живёт)', async () => {
    await applyAiWipeMark(UID, head(MARK));
    clearPullRewind(UID, 0);
    const db = await seed();
    await expect(applyAiWipeMark(UID, head(MARK))).resolves.toBe(true);
    expect(await db.count('aiSummaries')).toBe(1);
    expect(peekPullRewind(UID)).toBeNull();
  });

  it('3. голова не прочиталась — «не сверено», ничего не стёрто; отметки нет — сверено', async () => {
    const db = await seed();
    h.head.mockRejectedValueOnce(new Error('сеть'));
    await expect(applyAiWipeMark(UID)).resolves.toBe(false);
    expect(await db.count('aiSummaries')).toBe(1);
    h.head.mockResolvedValueOnce(head(null));
    await expect(applyAiWipeMark(UID)).resolves.toBe(true);
    expect(await db.count('aiSummaries')).toBe(1);
  });

  it('4. ручная выгрузка: без сверки — отказ и ни одной выгрузки; после стирания выгружать нечего', async () => {
    await seed();
    h.head.mockRejectedValueOnce(new Error('сеть'));
    await expect(AIDerivedDataSyncService.syncAllDerivedData(UID)).rejects.toThrow('AI_WIPE_MARK_UNKNOWN');
    expect(h.saveSummary).not.toHaveBeenCalled();
    // Отметка новая: проход сначала стирает здешние копии — выгружать нечего.
    h.head.mockResolvedValue(head(MARK));
    await AIDerivedDataSyncService.syncAllDerivedData(UID).catch(() => undefined);
    expect(h.saveSummary).not.toHaveBeenCalled();
  });

  it('5. B стирает всё, что стёр инициатор: портрет и память в IndexedDB, кэш портрета', async () => {
    const db = await seed();
    await db.put('aiPortrait', { id: 'singleton', text: 'синтетический портрет' } as never);
    await db.put('aiChatMemory', { id: 'm1', text: 'синтетика' } as never);
    localStorage.setItem(`ai_user_portrait_${UID}`, 'синтетический портрет');
    await applyAiWipeMark(UID, head(MARK));
    expect(await db.count('aiPortrait')).toBe(0);
    expect(await db.count('aiChatMemory')).toBe(0);
    expect(localStorage.getItem(`ai_user_portrait_${UID}`)).toBeNull();
  });

  it('6. стёрто посреди ручной выгрузки — остаток списка не выгружается', async () => {
    const db = await getLocalDb(UID);
    for (const n of [1, 2]) {
      const id = `n${n}`;
      await db.put('documents', { id, uuid: `aaaaaaaa-bbbb-4ccc-8ddd-00000000000${n}` } as never);
      await db.put('aiSummaries', { documentId: id, documentUuid: `aaaaaaaa-bbbb-4ccc-8ddd-00000000000${n}`, summary: 'синтетика' } as never);
    }
    // Первая выгрузка — в это время быстрая полоса сверила отметку и стёрла копии.
    h.saveSummary.mockImplementationOnce(async () => { await db.clear('aiSummaries'); });
    await AIDerivedDataSyncService.syncAllSummaries(UID);
    expect(h.saveSummary).toHaveBeenCalledTimes(1);
  });

  it('7. стёрто, пока строка шифруется перед отправкой, — в облако она не уходит', async () => {
    await seed();
    await (await getLocalDb(UID)).put('aiSummaries', { documentId: 'n1', documentUuid: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', summary: 'синтетика' } as never);
    h.head.mockResolvedValue(head(MARK));
    h.onEncrypt = async () => {
      h.onEncrypt = undefined;
      await applyAiWipeMark(UID);   // быстрая полоса увидела отметку посреди отправки
    };
    await AIDerivedDataSyncService.syncAllSummaries(UID);
    expect(h.saveSummary).not.toHaveBeenCalled();
  });
});
