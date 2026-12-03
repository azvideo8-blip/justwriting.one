/**
 * 0054: отметка «данные ИИ стёрты», которую это устройство уже учло. Строка —
 * значение `wiped_at` из базы как есть (часов устройства нет). Пишут: устройство,
 * само нажавшее «Удалить все данные ИИ» (settings), и сверка головы (features/ai).
 */
const seenKey = (uid: string) => `ai_wiped_seen_${uid}`;

export function getAiWipeSeen(uid: string): string | null {
  return localStorage.getItem(seenKey(uid));
}

export function markAiWipeSeen(uid: string, wipedAt: string): void {
  localStorage.setItem(seenKey(uid), wipedAt);
}

/**
 * Быстрая полоса: нужно ли вообще сверять отметку (грузить модуль стирания). Без
 * поля или с уже учтённой отметкой — нет, и заход идёт без лишнего ожидания (CI
 * 03.12: лишний await на каждом заходе сдвинул порядок в fastLane seed 18). Не
 * разобралась голова — да: пусть сверка решит сама.
 */
export function aiWipeMarkPending(uid: string, head: string): boolean {
  try {
    const wipedAt = (JSON.parse(head) as { wiped_at?: unknown }).wiped_at;
    if (wipedAt === undefined || wipedAt === null) return false;
    return wipedAt !== getAiWipeSeen(uid);
  } catch {
    return true;
  }
}
