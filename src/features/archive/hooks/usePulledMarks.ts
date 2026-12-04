import { create } from 'zustand';
import type { ArchiveSession } from '../types';

// MV-6b: заметки, пришедшие с другого устройства в последнем заборе. Пометка живёт
// недолго и снимается сама: Virtuoso перемонтирует строку при прокрутке, и вечная
// пометка зажигала бы свет заново. При «уменьшить движение» вместо света — слово
// «обновлено», оно держится дольше: его нужно успеть прочитать.
export type PulledMark = 'glow' | 'word';
const GLOW_MS = 1500;
const WORD_MS = 4000;
// Свет — чтобы заметить одно-два пришедших, а не залить список: пачка больше —
// тихо обновляется.
const MAX_LIT = 5;

const usePulledStore = create<{ marks: Record<string, PulledMark> }>(() => ({ marks: {} }));

export const usePulledMark = (sessionId: string): PulledMark | undefined =>
  usePulledStore(s => s.marks[sessionId]);

/**
 * Какие строки светить. Не светим: забор без идентификаторов (старый путь), первый
 * забор на пустом устройстве, пачку больше пяти, корзину, заметку, открытую сейчас
 * (превью или редактор). Сопоставление — по местному id и облачному (`linkedCloudId`):
 * забор знает uuid, у пришедшей заметки он и есть облачный id.
 */
export function pickPulledRows(
  ids: string[] | undefined,
  before: ArchiveSession[],
  fresh: ArchiveSession[],
  openIds: ReadonlyArray<string | null | undefined>,
): string[] {
  if (!ids?.length || ids.length > MAX_LIT || before.length === 0) return [];
  const want = new Set(ids);
  return fresh
    .filter(s => !s.trashedAt && !openIds.includes(s.id)
      && (want.has(s.id) || (s._linkedCloudId !== undefined && want.has(s._linkedCloudId))))
    .map(s => s.id);
}

export function markPulled(sessionIds: string[]): void {
  // Тот же забор дважды (два вызывающих присоединились к одному) свет не перезапускает.
  const fresh = sessionIds.filter(id => !usePulledStore.getState().marks[id]);
  if (fresh.length === 0) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const kind: PulledMark = reduce ? 'word' : 'glow';
  usePulledStore.setState(s => ({ marks: { ...s.marks, ...Object.fromEntries(fresh.map(id => [id, kind])) } }));
  setTimeout(() => {
    usePulledStore.setState(s => {
      const marks = { ...s.marks };
      for (const id of fresh) delete marks[id];
      return { marks };
    });
  }, reduce ? WORD_MS : GLOW_MS);
}
