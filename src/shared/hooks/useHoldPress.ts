import { useEffect, useRef } from 'react';

/** Удержание пальца — как у строки диалога (MobileDialogueListSheet) и заметки (NoteRow). */
export const HOLD_PRESS_MS = 500;

/**
 * Аудит 03.12 обл. 8 Н-2: удержание фишки на телефоне открывает действия с ней.
 * После удержания отпускание пальца даёт click — `swallowClick()` его гасит, иначе
 * фишка ещё и переключала фильтр под только что открытым листом.
 */
export function useHoldPress(ms = HOLD_PRESS_MS) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
  };
  useEffect(() => cancel, []);
  const handlers = (onHold: () => void) => ({
    onPointerDown: () => {
      fired.current = false;
      cancel();
      timer.current = window.setTimeout(() => { timer.current = null; fired.current = true; onHold(); }, ms);
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
  });
  const swallowClick = (): boolean => {
    if (!fired.current) return false;
    fired.current = false;
    return true;
  };
  return { handlers, swallowClick };
}
