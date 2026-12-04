import { STORAGE_KEYS } from '../constants/storageKeys';

const GUEST_ID_KEY = STORAGE_KEYS.GUEST_ID;

function randomUUID(): string {
  return crypto.randomUUID();
}

// Ревью 0.11.37: гость, стёртый «Выйти и удалить данные», не возвращается из
// sessionStorage соседней вкладки (localStorage подметает выход; вкладка выхода чистит
// только свой sessionStorage). Иначе черновик следующего человека до минуты отсекает метка.
function wiped(id: string): boolean {
  return localStorage.getItem(STORAGE_KEYS.SIGNOUT_WIPE_MARK_PREFIX + id) != null;
}

export function getOrCreateGuestId(): string {
  let id = localStorage.getItem(GUEST_ID_KEY);
  if (!id) {
    const saved = sessionStorage.getItem(GUEST_ID_KEY);
    if (saved && !wiped(saved)) {
      id = saved;
      localStorage.setItem(GUEST_ID_KEY, id);
    }
  }
  if (!id) {
    id = `guest_${randomUUID()}`;
    localStorage.setItem(GUEST_ID_KEY, id);
  }
  sessionStorage.setItem(GUEST_ID_KEY, id);
  return id;
}
