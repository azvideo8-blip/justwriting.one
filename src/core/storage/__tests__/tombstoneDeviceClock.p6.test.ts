// П-6: часы устройства решают, побеждает ли удаление разговора при слиянии
// (dialogueMerge.ts:68-69 → :234) и снимает ли list() надгробие локально и в облаке
// (AIDialogueService.ts:200-202). Серверные отметки те же — меняются только часы прибора.
// Исправлено: слияние решает по наличию отметки удаления; срок — только уборка list().
// Мутация: вернуть isTombstoned(local, now) в mergeDialogues — красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mergeDialogues, isTombstoned } from '../dialogueMerge';
import type { AIDialogue } from '../localDb';

const DAY = 24 * 60 * 60 * 1000;
const T = Date.UTC(2026, 11, 1); // удаление и серверная отметка надгробия

const tomb: AIDialogue = {
  id: 'dlg_p6', title: '', messages: [], createdAt: T - DAY, updatedAt: T, deletedAt: T, schema: 2,
} as unknown as AIDialogue;
const liveStale: AIDialogue = {
  id: 'dlg_p6', title: 'MARKER_P6', createdAt: T - DAY, updatedAt: T - DAY, schema: 2,
  messages: [{ id: 'm1', role: 'user', content: 'MARKER_P6_DELETED_TEXT', createdAt: T - DAY }],
} as unknown as AIDialogue;

afterEach(() => vi.useRealTimers());

describe('П-6: удаление разговора против часов прибора', () => {
  it('одни и те же записи, разные часы — исход слияния один', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T + DAY); // часы верные
    expect(isTombstoned(tomb)).toBe(true);
    expect(mergeDialogues(tomb, liveStale).messages).toEqual([]);

    vi.setSystemTime(T + 91 * DAY); // прибор убежал на 90 дней
    expect(isTombstoned(tomb)).toBe(false); // уборка list() его снимет — это срок, не спор
    // удалённый текст возвращается: решение принято часами прибора
    expect(mergeDialogues(tomb, liveStale).messages.map(m => m.content)).toEqual([]);
    expect(mergeDialogues(liveStale, tomb).deletedAt).toBe(T);
  });

});
