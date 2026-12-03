import { fetchSyncHead } from '../../../core/sync/syncHead';
import { requestPullRewind } from '../../../core/sync/pullRewind';
import { wipeLocalAiData } from '../../auth/services/aiLocalWipe';
import { invalidateEmbeddingIndexCache } from '../../../core/services/embeddingIndexCache';
import { invalidateMiniSearchCache } from '../utils/retrieval/indexCache';
import { getAiWipeSeen, markAiWipeSeen } from '../../../core/ai/aiWipeSeen';

/**
 * 0054 (решение владельца 03.12): «Удалить все данные ИИ» на одном устройстве ставит
 * на аккаунт отметку времени сервера. Устройство, увидевшее в голове (`sync_head`)
 * отметку новее своей, стирает свои данные ИИ и перечитывает облако с начала:
 * там остались только разборы, сделанные после стирания. Выгрузка разборов ждёт,
 * пока отметка не сверена, — иначе старые копии этого устройства вернули бы стёртое.
 *
 * Отметки сравниваются строкой как есть (обе — из базы), часов устройства нет.
 */
/**
 * Сверить отметку стирания. `head` — уже прочитанная голова (быстрая полоса) или
 * не передана — прочитать. `true` — сверено, выгружать можно; `false` — нет ответа
 * (голова не прочиталась или не разобралась), выгрузку не начинать.
 */
export async function applyAiWipeMark(uid: string, head?: string): Promise<boolean> {
  let wipedAt: string | null;
  let seen: string | null;
  try {
    const raw = JSON.parse(head ?? await fetchSyncHead()) as { wiped_at?: unknown };
    // Голова без поля — сервер до 0054: стирать нечего.
    if (raw.wiped_at === undefined || raw.wiped_at === null) return true;
    if (typeof raw.wiped_at !== 'string') return false;
    wipedAt = raw.wiped_at;
    seen = getAiWipeSeen(uid);
  } catch {
    return false;
  }
  if (seen === wipedAt) return true;

  // ponytail: стирается всё локальное, как на устройстве-инициаторе, в том числе
  // разбор или разговор, сделанные здесь после стирания и ещё не выгруженные; облачные
  // приедут перечиткой с начала.
  await wipeLocalAiData(uid);
  invalidateEmbeddingIndexCache();
  invalidateMiniSearchCache();
  requestPullRewind(uid, null);
  markAiWipeSeen(uid, wipedAt);
  return true;
}
