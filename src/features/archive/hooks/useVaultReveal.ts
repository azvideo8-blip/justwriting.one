import { useLayoutEffect, useRef, type RefObject } from 'react';

// ponytail: слот каскада — грубо «одна строка списка» (~90 px). Карточки сетки
// выше, у них каскад идёт по рядам через слот. Точный номер видимой строки —
// если на глаз каскад начнёт врать.
const SLOT_PX = 90;
const SLOTS = 8;

/**
 * MV-4b: сейф открыли — заголовок строки, которая только что была «Заметка
 * зашифрована», проявляется (прозрачность, 240 мс), каскадом 40 мс по первым
 * восьми видимым строкам. Строки ниже и за экраном встают сразу; строка, которая
 * запертой не была, не анимируется никогда. При «уменьшить движение» каскада нет.
 * Ref вешается на заголовок открытой строки.
 */
export function useVaultReveal<T extends HTMLElement>(locked: boolean): RefObject<T | null> {
  const ref = useRef<T>(null);
  const wasLocked = useRef(locked);
  useLayoutEffect(() => {
    const justOpened = wasLocked.current && !locked;
    wasLocked.current = locked;
    const el = ref.current;
    if (!justOpened || !el || typeof el.animate !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const listTop = el.closest('[data-virtuoso-scroller]')?.getBoundingClientRect().top ?? 0;
    const slot = Math.floor((el.getBoundingClientRect().top - listTop) / SLOT_PX);
    if (slot < 0 || slot >= SLOTS) return;
    el.animate({ opacity: [0, 1] }, { duration: 240, delay: slot * 40, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'backwards' });
  }, [locked]);
  return ref;
}
