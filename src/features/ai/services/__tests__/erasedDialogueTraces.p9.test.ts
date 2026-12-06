// П-9: dropDialoguesErasedInCloud (AIRestoreService.ts:124-155) убирает только голову
// разговора. Событие разговора (aiDialogueEvents, пересказ) остаётся и уходит ИИ
// блоком «Выводы прошлых разговоров» (chatContext/proactive.ts:108-131): фильтр там —
// только «показан»/«цитирует скрытое», существование головы не проверяется.
// Обычное удаление (AIDialogueService.delete) событие, память и грани убирает.
// Мутации: снять removeDialogueTraces в dropDialoguesErasedInCloud — красное второе
// утверждение; плюс снять фильтр liveDialogues в proactive — красное первое.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb, resetDbInstance } from '../../../../core/storage/localDb';
import { DataProvider } from '../../../../core/data';
import { dropDialoguesErasedInCloud } from '../AIRestoreService';
import { buildProactiveBlock } from '../chatContext/proactive';

beforeEach(async () => {
  resetDbInstance();
  await new Promise<void>(r => { const q = indexedDB.deleteDatabase('justwriting-local'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
});

describe('П-9: разговор, стёртый в облаке, на долго офлайн устройстве', () => {
  it('после снятия головы пересказ разговора не уходит в контекст ИИ', async () => {
    const db = await getLocalDb();
    await db.put('aiDialogues', {
      id: 'dlg_p9', title: 'MARKER_P9', personaId: 'p', personaName: 'P', personaEmoji: '🙂',
      messages: [{ id: 'm1', role: 'user', content: 'MARKER_P9_TEXT' }], createdAt: 1, updatedAt: 2,
    } as never);
    await db.put('aiDialogueEvents', {
      dialogueId: 'dlg_p9', date: '2026-08-01', month: '2026-08', personaId: 'p', personaName: 'P',
      summary: 'MARKER_P9_ERASED_SUMMARY',
    });
    // край: сервер отвечает «строка — надгробие» (0047, deleted = true)
    vi.spyOn(DataProvider, 'syncPush').mockResolvedValue([
      { status: 'conflict', row: { rev: 3, deleted: true, payload: {}, checksum: null, stamped_at: 1 } },
    ] as never);

    const res = await dropDialoguesErasedInCloud(db, new Set());
    expect(res).toEqual({ dropped: 1, failed: false });
    expect(await db.get('aiDialogues', 'dlg_p9')).toBeUndefined();

    const block = await buildProactiveBlock({ personaId: 'other' });
    expect(block, 'пересказ стёртого разговора ушёл в контекст ИИ').not.toContain('MARKER_P9_ERASED_SUMMARY');
    expect(await db.get('aiDialogueEvents', 'dlg_p9'), 'событие стёртого разговора осталось').toBeUndefined();
  });
});
