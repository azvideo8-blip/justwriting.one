import { fetchSyncHead } from '../../../core/sync/syncHead';
import { requestPullRewind } from '../../../core/sync/pullRewind';
import { getLocalDb } from '../../../core/storage/localDb';
import { invalidateEmbeddingIndexCache } from '../../../core/services/embeddingIndexCache';
import { invalidateMiniSearchCache } from '../utils/retrieval/indexCache';
import { getAiWipeSeen, markAiWipeSeen } from '../../../core/ai/aiWipeSeen';

/**
 * 0054 (решение владельца 03.12): «Удалить все данные ИИ» на одном устройстве ставит
 * на аккаунт отметку времени сервера. Устройство, увидевшее в голове (`sync_head`)
 * отметку новее своей, стирает свои сводки и векторы и перечитывает облако с начала:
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

  // ponytail: стирается всё локальное, в том числе разбор, сделанный здесь после
  // стирания и ещё не выгруженный, — его можно разобрать заново; облачные приедут
  // перечиткой с начала.
  const db = await getLocalDb(uid);
  await db.clear('aiSummaries');
  await db.clear('aiEmbeddings');
  const tx = db.transaction('documents', 'readwrite');
  for (const doc of await tx.store.getAll()) {
    if (doc.aiProcessed) await tx.store.put({ ...doc, aiProcessed: false });
  }
  await tx.done;
  invalidateEmbeddingIndexCache();
  invalidateMiniSearchCache();
  requestPullRewind(uid, null);
  markAiWipeSeen(uid, wipedAt);
  return true;
}
