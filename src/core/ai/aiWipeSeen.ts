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
