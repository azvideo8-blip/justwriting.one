import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';

// MV-7: строка ушла из списка (в корзину, из корзины, навсегда) — соседи съезжаются,
// а не перескакивают. View Transitions, как у смены темы (`ThemeProvider`): снимок
// «до» берётся на входе, поэтому состояние обязано закоммититься синхронно внутри
// колбэка. Оборачивается только свой синхронный коммит после своей операции — не
// поиск, не сортировка, не приход с сервера.
//
// Имена строк живут только на время перехода: пока на <html> стоит атрибут, CSS
// даёт строкам `.vt-row` имя перехода из их `--vtn` и снимает имя с корня
// (`index.css`). Постоянные имена дали бы снимок каждой строки в любом переходе,
// включая смену темы.
const ATTR = 'data-list-vt';
const CLIP = '--vt-clip';

let running: ViewTransition | null = null;

/** Инлайн-имя строки для перехода: префикс + id, валидный CSS-идентификатор. */
export const vtRowStyle = (id: string) => ({ '--vtn': `n-${id.replace(/[^\w-]/g, '_')}` }) as CSSProperties;

// Снимок строки рисуется поверх страницы целиком, даже если строка наполовину ушла
// под шапку или лежит в запасе виртуального списка под нижней панелью. Слой
// перехода обрезается по видимому окну списка — пересечению всех прокручиваемых
// предков строки. Один замер на переход, не на кадр.
function listClip(): string | null {
  let el = document.querySelector('.vt-row')?.parentElement;
  let top = 0, left = 0, right = window.innerWidth, bottom = window.innerHeight;
  for (; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === 'visible') continue;
    const r = el.getBoundingClientRect();
    top = Math.max(top, r.top); left = Math.max(left, r.left);
    right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
  }
  if (right <= left || bottom <= top) return null;
  return `inset(${top}px ${window.innerWidth - right}px ${window.innerHeight - bottom}px ${left}px)`;
}

/** Коммитит изменение списка под переходом. Нет API или «уменьшить движение» — сразу, как раньше. */
export function withListTransition(commit: () => void): void {
  if (typeof document.startViewTransition !== 'function'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    commit();
    return;
  }
  // Предыдущий переход ещё идёт — доигрывать его незачем, список уже другой.
  running?.skipTransition();
  const root = document.documentElement;
  root.setAttribute(ATTR, '');
  const clip = listClip();
  if (clip) root.style.setProperty(CLIP, clip); else root.style.removeProperty(CLIP);
  const transition = document.startViewTransition(() => flushSync(commit));
  running = transition;
  // Пропущенный переход (оборван следующим удалением, вкладка скрыта) отклоняет
  // `ready`. Без слушателя это unhandledrejection → журнал ошибок на успешном действии.
  transition.ready.catch(() => {});
  // Снять и при успехе, и при отказе: оставшийся атрибут держал бы имена у строк,
  // и следующая смена темы снимала бы каждую строку отдельно.
  const release = () => {
    if (running !== transition) return;
    running = null;
    root.removeAttribute(ATTR);
    root.style.removeProperty(CLIP);
  };
  transition.finished.then(release, release);
}
