/**
 * Метка «идёт выход со стиранием» — общая для вкладок (localStorage).
 *
 * `SIGNED_OUT` приходит в соседние вкладки только после ответа сервера, а база
 * к этому времени уже стёрта: их таймеры черновика записали бы его обратно.
 * Мутатор черновика (draftWriter.applyWrite) читает метку и не пишет (Н-4).
 * Срок — чтобы метка от прерванного выхода не съела чужой черновик потом;
 * новый вход снимает её сразу (supabaseAuthProvider).
 *
 * Дейлик 04.12 Н-1: метка называет, чьё стирание идёт — аккаунт и гостя этого
 * браузера (гостевые строки общей базы стираются вместе с аккаунтом,
 * AuthService.wipeGuestAndAccountFromSharedDb). Общая метка без имени минуту
 * отсекала черновик любого следующего человека — гостя, который сел писать
 * после чужого стирания, или вкладки другого аккаунта.
 * Н-2: подметание аккаунта (clearAccountScopedStorage) метку не трогает — она
 * ставится ДО стирания и должна дожить до его конца.
 */
import { STORAGE_KEYS } from '../../shared/constants/storageKeys';

export const WIPE_MARK_PREFIX = STORAGE_KEYS.SIGNOUT_WIPE_MARK_PREFIX;
const WIPE_MARK_TTL_MS = 60_000;

/** Гость этого браузера в момент стирания: новый гость получит другой id. */
function currentGuestId(): string | null {
  try { return localStorage.getItem('jw_guest_id'); } catch { return null; }
}

// П-5 (аудит 06.12): выход ставит метку дважды (до стирания и перед выходом с
// сервера), а между ними подметание снимает `jw_guest_id`, и соседняя вкладка может
// создать нового гостя. Перечитанный id пометил бы его — его черновик минуту не
// писался бы. Гость запоминается при первой постановке; `undefined` — ещё не ставили.
let markedGuest: string | null | undefined;

export function setSignOutWipeMark(uid: string | null | undefined): void {
  const at = String(Date.now());
  if (markedGuest === undefined) markedGuest = currentGuestId();
  for (const id of [uid, markedGuest]) {
    if (!id) continue;
    try { localStorage.setItem(WIPE_MARK_PREFIX + id, at); } catch { /* приватный режим: вкладка выхода держит флаг в памяти */ }
  }
}

export function clearSignOutWipeMark(uid: string | null | undefined): void {
  markedGuest = undefined;
  if (!uid) return;
  try { localStorage.removeItem(WIPE_MARK_PREFIX + uid); } catch { /* нечего снимать */ }
}

export function signOutWipeMarkFresh(uid: string | null | undefined): boolean {
  if (!uid) return false;
  try {
    return Date.now() - Number(localStorage.getItem(WIPE_MARK_PREFIX + uid) ?? 0) < WIPE_MARK_TTL_MS;
  } catch {
    return false;
  }
}

/**
 * Ключ с uid не остаётся навсегда (S-17): старт приложения снимает истёкшие
 * метки, молодую добирает таймер (как отметку добровольного выхода).
 */
export function sweepStaleSignOutWipeMarks(): void {
  try {
    localStorage.removeItem('jw_signout_wipe_at'); // прежняя общая метка (до дейлика 04.12)
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(WIPE_MARK_PREFIX)) continue;
      const age = Date.now() - Number(localStorage.getItem(key));
      if (age >= WIPE_MARK_TTL_MS || Number.isNaN(age)) localStorage.removeItem(key);
      else setTimeout(() => { try { localStorage.removeItem(key); } catch { /* приватный режим */ } }, WIPE_MARK_TTL_MS - age);
    }
  } catch { /* приватный режим */ }
}
