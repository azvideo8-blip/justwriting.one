import { flushSync } from 'react-dom';
import { flagEnabled } from '../../../core/sync/syncFlags';

// MV-8: заголовок нажатой строки переезжает на место заголовка читалки (телефон) и
// обратно по «‹ Заметки». View Transitions, как у ухода строки (`listTransition`):
// снимок «до» берётся на входе, поэтому коммит синхронный (`flushSync`). Имя
// перехода живёт только на время перехода и только у двух узлов — заголовка
// строки (`data-note-title`) и `h1` читалки: на старом снимке у одного, на новом
// у другого (два одинаковых имени разом браузер не примет). Длительности корня и
// группы — под своим атрибутом на <html> (`index.css`), смена темы (MO-1) их не видит.

const ATTR = 'data-note-vt';
const NAME = 'note-title';

/** Флаг владельца: без строки в `feature_flags`, у гостя и при сбое чтения — выключено. */
export const noteMorphEnabled = (uid: string | undefined): Promise<boolean> =>
  uid ? flagEnabled('note_morph', uid, false, 'featureFlag_noteMorph') : Promise.resolve(false);

export interface MorphConditions {
  /** Есть `document.startViewTransition`. */
  api: boolean;
  /** «Уменьшить движение». */
  reduce: boolean;
  /** Кусок читалки уже загружен: иначе `flushSync` закоммитит пустой Suspense. */
  chunkReady: boolean;
  /** Заголовок нажатой строки (вход) или строки, куда вернуться (возврат), виден на экране. */
  partner: boolean;
}

/** Можно ли переезжать. Нельзя — кроссфейд. Системное «назад» сюда не приходит: оно идёт через onClose. */
export const canMorph = (c: MorphConditions): boolean => c.api && !c.reduce && c.chunkReady && c.partner;

export const rowTitleEl = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-note-title="${CSS.escape(id)}"]`);
const readerTitleEl = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="note-reader"] .reader-title');

const onScreen = (r: DOMRect) => r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;

export function morphConditions(partner: HTMLElement | null, chunkReady: boolean): MorphConditions {
  return {
    api: typeof document.startViewTransition === 'function',
    reduce: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    chunkReady,
    // Строка в запасе виртуального списка за краем экрана — всё равно что нет.
    partner: partner !== null && onScreen(partner.getBoundingClientRect()),
  };
}

function run(from: HTMLElement, commit: () => void, target: () => HTMLElement | null, after?: () => void): void {
  const root = document.documentElement;
  root.setAttribute(ATTR, '');
  from.style.viewTransitionName = NAME;
  let to: HTMLElement | null = null;
  const transition = document.startViewTransition(() => {
    from.style.viewTransitionName = '';
    flushSync(commit);
    after?.();
    to = target();
    if (to) to.style.viewTransitionName = NAME;
  });
  // Пропущенный переход отклоняет `ready` (см. listTransition, MV-7).
  transition.ready.catch(() => {});
  const release = () => {
    root.removeAttribute(ATTR);
    from.style.viewTransitionName = '';
    if (to) to.style.viewTransitionName = '';
  };
  transition.finished.then(release, release);
}

/** Открыть читалку переездом заголовка строки. */
export function morphOpen(id: string, commit: () => void): void {
  const from = rowTitleEl(id);
  if (!from) { commit(); return; }
  run(from, commit, readerTitleEl);
}

/** Закрыть читалку переездом `h1` обратно в строку. Нет `h1` — просто закрыть. */
export function morphClose(id: string, commit: () => void): void {
  const from = readerTitleEl();
  if (!from) { commit(); return; }
  const reader = from.closest<HTMLElement>('[data-testid="note-reader"]');
  // Читалка уходит через AnimatePresence и ещё кадр стоит в DOM: на новом снимке
  // её быть не должно, иначе она закроет строку, куда едет заголовок.
  run(from, commit, () => rowTitleEl(id), () => { if (reader) reader.style.display = 'none'; });
}
