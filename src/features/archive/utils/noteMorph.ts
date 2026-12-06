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
const READER = '[data-testid="note-reader"]';

/** Флаг владельца: без строки в `feature_flags`, у гостя и при сбое чтения — выключено.
 *  Н-7: читается у всех на каждом входе в архив — без сети молча, не «нет связи» в журнал. */
export const noteMorphEnabled = (uid: string | undefined): Promise<boolean> =>
  uid ? flagEnabled('note_morph', uid, false, null) : Promise.resolve(false);

/**
 * Можно ли переезжать: есть API, не «уменьшить движение», кусок читалки загружен
 * (иначе `flushSync` закоммитит пустой Suspense), узел-партнёр виден на экране —
 * заголовок строки (вход) или строка, куда вернуться (возврат). Нельзя — кроссфейд.
 * Системное «назад» сюда не приходит: оно идёт через onClose.
 */
export const canMorph = (api: boolean, reduce: boolean, chunkReady: boolean, partner: boolean): boolean =>
  api && !reduce && chunkReady && partner;

export const rowTitleEl = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-note-title="${CSS.escape(id)}"]`);
const readerTitleEl = (): HTMLElement | null => document.querySelector<HTMLElement>(`${READER} .reader-title`);

/** canMorph по живой странице. Строка в запасе виртуального списка за краем экрана — всё равно что нет. */
export function mayMorph(partner: HTMLElement | null, chunkReady: boolean): boolean {
  const r = partner?.getBoundingClientRect();
  return canMorph(
    typeof document.startViewTransition === 'function',
    window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    chunkReady,
    !!r && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight,
  );
}

const name = (el: HTMLElement | null, v: string) => { if (el) el.style.viewTransitionName = v; };

/**
 * Открыть (open) читалку переездом заголовка строки или закрыть переездом `h1`
 * обратно в строку. Узла-источника нет — просто commit.
 */
export function morph(id: string, open: boolean, commit: () => void): void {
  const from = open ? rowTitleEl(id) : readerTitleEl();
  if (!from) { commit(); return; }
  const reader = from.closest<HTMLElement>(READER);
  const root = document.documentElement;
  root.setAttribute(ATTR, '');
  name(from, NAME);
  let to: HTMLElement | null = null;
  const transition = document.startViewTransition(() => {
    name(from, '');
    flushSync(commit);
    // Читалка уходит через AnimatePresence и ещё кадр стоит в DOM: на новом снимке
    // её быть не должно, иначе она закроет строку, куда едет заголовок.
    if (reader) reader.style.display = 'none';
    to = open ? readerTitleEl() : rowTitleEl(id);
    name(to, NAME);
  });
  // Пропущенный переход отклоняет `ready` (см. listTransition, MV-7).
  transition.ready.catch(() => {});
  const release = () => {
    root.removeAttribute(ATTR);
    name(from, '');
    name(to, '');
  };
  transition.finished.then(release, release);
}
