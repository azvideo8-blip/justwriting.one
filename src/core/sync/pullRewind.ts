import { reportError } from '../../shared/errors/reportError';

/**
 * SYS-5: удаление ИИ-записи уступило чужой версии — здешняя копия уже стёрта, а
 * облако не изменилось, поэтому голова (`sync_head`) та же и быстрая полоса больше
 * ничего не заберёт. Ядро ставит заявку «перечитать с отметки», забор ИИ-данных
 * (features/ai, `fastPull`) её исполняет и снимает только после чистого прохода —
 * заявка не сгорает на отказе.
 */
const keyOf = (uid: string) => `ai_pull_rewind_${uid}`;

/** `stampMs` — отметка версии, которую надо забрать; `null` — не знаем: с начала. */
export function requestPullRewind(uid: string, stampMs: number | null): void {
  const target = stampMs === null ? 0 : Math.max(0, stampMs - 1);
  try {
    const cur = localStorage.getItem(keyOf(uid));
    if (cur === null || !(Number(cur) <= target)) localStorage.setItem(keyOf(uid), String(target));
  } catch (e) {
    reportError(e, { action: 'pullRewind_request' }, 'warning');
  }
}

/** Отметка, с которой перечитать, или `null` — заявки нет. Сбой чтения — «перечитать с начала». */
export function peekPullRewind(uid: string): number | null {
  try {
    const raw = localStorage.getItem(keyOf(uid));
    if (raw === null) return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/** Снять заявку после чистого забора — только ту, что исполнили (новую не трогаем). */
export function clearPullRewind(uid: string, served: number): void {
  try {
    // EC-8: нечисловое значение peek читает как 0 — его и снимаем, иначе оно жило вечно.
    const raw = localStorage.getItem(keyOf(uid));
    if (raw !== null && (raw === String(served) || !Number.isFinite(Number(raw)))) localStorage.removeItem(keyOf(uid));
  } catch (e) {
    reportError(e, { action: 'pullRewind_clear' }, 'warning');
  }
}
