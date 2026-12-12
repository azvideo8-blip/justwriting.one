// Удаление заметки сносит портрет (он мог опираться на неё). Проход генерации,
// начатый ДО удаления, дописывал портрет обратно — и разбор удалённой заметки
// возвращался и в облако (R3-009). Проход запоминает эпоху на старте и не
// сохраняет результат, если она сменилась.
// Счётчик одной вкладки: скрытие в соседней или с другого устройства его не
// поднимает — поэтому проход портрета ещё и перечитывает свои источники из общей
// базы перед каждым разделом (sourcesStillVisible, аудит 12.12 Н-3).
let epoch = 0;

export function invalidatePortrait(): void {
  epoch += 1;
}

export function getPortraitEpoch(): number {
  return epoch;
}

/** EC-12 (Г-3): ключ отметки «портрет собран на этом устройстве» — один для писателя
 *  (markPortraitBuiltHere) и читателя (noteDerivativePurge). */
export function portraitBuiltHereKey(uid: string | null | undefined): string {
  return uid ? `ai_user_portrait_built_${uid}` : 'ai_user_portrait_built_guest';
}

export function markPortraitBuiltHere(uid: string | null | undefined, builtAt: number): void {
  try { localStorage.setItem(portraitBuiltHereKey(uid), String(builtAt)); } catch { /* намеренно: без отметки уборка просто удалит портрет */ }
}
