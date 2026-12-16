import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '@/core/storage/localDb';
import { putDerived } from '@/core/ai/derivedWrite';
import { bumpDerivedGeneration, derivedWriteGuard } from '@/core/ai/derivedGeneration';

// Аудит 16.12: единственная запись производного ИИ.
const UID = 'MARKER_A56_PUT_DERIVED';

beforeEach(async () => {
  localStorage.clear();
  const db = await getLocalDb(UID);
  for (const s of ['documents', 'aiChatMemory', 'aiSummaries'] as const) await db.clear(s);
  await db.put('documents', { id: 'local_n1', uuid: 'u1', title: 't', currentVersion: 1, tags: [] } as never);
});

const mem = (extra: Record<string, unknown> = {}) =>
  ({ id: 'm1', kind: 'fact', text: 'синтетика', sourceDialogueId: 'd1', createdAt: 1, updatedAt: 1, ...extra }) as never;

describe('a56: putDerived', () => {
  it('строка с uuid заметки: уборка по местному номеру — не пишется', async () => {
    const db = await getLocalDb(UID);
    const guard = derivedWriteGuard(UID, []);
    bumpDerivedGeneration(UID, 'local_n1');
    expect(await putDerived(db, 'aiChatMemory', mem(), guard, 'u1')).toBe(false);
    expect(await db.count('aiChatMemory')).toBe(0);
  });

  it('уборка другой заметки — пишется', async () => {
    const db = await getLocalDb(UID);
    const guard = derivedWriteGuard(UID, []);
    bumpDerivedGeneration(UID, 'local_other');
    expect(await putDerived(db, 'aiChatMemory', mem(), guard, 'u1')).toBe(true);
  });

  it('облачная отметка строки переносится, как у обёртки db.put (SF-5)', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiChatMemory', mem({ _cloudStampedAt: 777 }));
    await putDerived(db, 'aiChatMemory', mem({ text: 'новый текст' }), derivedWriteGuard(UID, []), null);
    const row = await db.get('aiChatMemory', 'm1') as unknown as Record<string, unknown>;
    expect(row.text).toBe('новый текст');
    expect(row._cloudStampedAt, 'отметка облачной версии потерялась').toBe(777);
  });

  // Пакет 0.11.57: запись по снимку строки (отметка «выгружено», облачная копия)
  // не затирает версию, появившуюся за время ожидания.
  const sum = (hash: string, at: number) => ({ documentId: 'local_n1', processedAt: at, contentHash: hash }) as never;

  it('та же версия — пишется; другой хэш при том же времени — нет', async () => {
    const db = await getLocalDb(UID);
    const g = derivedWriteGuard(UID, []);
    await db.put('aiSummaries', sum('h1', 5));
    expect(await putDerived(db, 'aiSummaries', sum('h1', 5), g, 'local_n1', { over: sum('h1', 5) })).toBe(true);
    await db.put('aiSummaries', sum('h2', 5));
    expect(await putDerived(db, 'aiSummaries', sum('h1', 5), g, 'local_n1', { over: sum('h1', 5) })).toBe(false);
    expect((await db.get('aiSummaries', 'local_n1') as unknown as { contentHash: string }).contentHash).toBe('h2');
  });

  it('строки не было, а за ожидание появилась — облачная копия не пишется', async () => {
    const db = await getLocalDb(UID);
    await db.put('aiSummaries', sum('local', 9));
    expect(await putDerived(db, 'aiSummaries', sum('cloud', 1), derivedWriteGuard(UID, []), 'local_n1', { over: undefined })).toBe(false);
  });
});
