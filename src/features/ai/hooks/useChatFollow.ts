import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

const NEAR_BOTTOM_PX = 80;
/** UX-10: дальше этого от низа показывается кнопка «вниз». */
const JUMP_PX = 160;
/** Отступ над репликой/ответом при выравнивании к верху ленты. */
const TOP_PAD = 12;

/**
 * SA-12: плавная прокрутка на каждый кусок потока дрожала, игнорировала
 * reduced motion и тянула вниз того, кто прокрутил вверх дочитать.
 * Теперь: `smooth` один раз при отправке (и не при reduced motion), во время
 * потока — `auto`, и только пока человек у низа (≤ 80 px). Уход от низа
 * определяет только он сам — колесо, касание, клавиши; рост содержимого его не
 * сбрасывает.
 */
/** Вниз — только внутри контейнера чата. scrollIntoView прокручивает всех
 *  прокручиваемых предков, включая страницу, и на телефоне уводил шапку экрана
 *  ИИ вверх при выборе длинного диалога (0.10.1). */
function scrollChatToEnd(end: HTMLElement | null, behavior: ScrollBehavior): void {
  const box = end?.closest<HTMLElement>('[data-chat-scroll]');
  box?.scrollTo({ top: box.scrollHeight, behavior });
}

/** Положение элемента в содержимом ленты (не окна): rect-разница плюс текущая прокрутка. */
function topInBox(box: HTMLElement, el: Element): number {
  return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
}

/** UX-10: последняя реплика человека (`data-chat-user`) — к верху ленты. Реплики нет в DOM — к концу, как раньше. */
function scrollChatToUser(end: HTMLElement | null, behavior: ScrollBehavior): void {
  const box = end?.closest<HTMLElement>('[data-chat-scroll]');
  if (!box) return;
  const users = box.querySelectorAll('[data-chat-user]');
  const user = users[users.length - 1];
  if (!user) { scrollChatToEnd(end, behavior); return; }
  box.scrollTo({ top: Math.max(0, topInBox(box, user) - TOP_PAD), behavior });
}

/**
 * UX-10: за потоком идём к низу, но верх ответа (элемент сразу за последней репликой человека) не
 * уводим выше верхнего края: начало длинного ответа не уезжает, читать его с начала не приходится
 * листать назад. Реплики нет в DOM — как раньше, просто к низу.
 */
function scrollChatFollowStream(end: HTMLElement | null): void {
  const box = end?.closest<HTMLElement>('[data-chat-scroll]');
  if (!box) return;
  const users = box.querySelectorAll('[data-chat-user]');
  const answer = users[users.length - 1]?.nextElementSibling;
  const bottom = box.scrollHeight;
  if (!answer) { box.scrollTo({ top: bottom, behavior: 'auto' }); return; }
  const target = Math.min(bottom, Math.max(0, topInBox(box, answer) - TOP_PAD));
  // Назад не прыгаем: ниже верха ответа человек уже дочитывает сам — поток его не тянет.
  if (target <= box.scrollTop) return;
  box.scrollTo({ top: target, behavior: 'auto' });
}

export function useChatFollow(
  endRef: RefObject<HTMLElement | null>,
  messageCount: number,
  lastRole: string | undefined,
  streamingMessage: string | null | undefined,
  dialogueId: string | null | undefined,
) {
  const following = useRef(true);
  const lastDialogue = useRef(dialogueId);
  // UX-10: человек ушёл от низа дальше JUMP_PX — показываем «вниз».
  const [away, setAway] = useState(false);
  const jumpToEnd = useCallback(() => {
    following.current = true;
    scrollChatToEnd(endRef.current, 'auto');
    setAway(false);
  }, [endRef]);

  useEffect(() => {
    let lastScrollTop = endRef.current?.closest<HTMLElement>('[data-chat-scroll]')?.scrollTop ?? 0;
    const recheck = (e: Event) => {
      const box = endRef.current?.closest<HTMLElement>('[data-chat-scroll]');
      if (!box || !(e.target instanceof Node) || !box.contains(e.target)) return;
      // N-14 (emil-review, хвост MQ-15): при быстром смахивании последний
      // touchmove приходит ещё в 80 px от низа, `following` оставался `true`, и
      // следующий кусок потока уводил читателя вниз, обрывая инерцию iOS. По
      // событию `scroll` уход видно по настоящему движению: сбрасываем только
      // когда человек поехал ВВЕРХ и оказался от низа дальше порога. Своё
      // прокручивание вниз (scrollChatToEnd) при этом ничего не снимает.
      if (e.type === 'scroll') {
        setAway(box.scrollHeight - box.scrollTop - box.clientHeight > JUMP_PX);
        const top = box.scrollTop;
        const upward = top < lastScrollTop - 1;
        lastScrollTop = top;
        if (upward && box.scrollHeight - top - box.clientHeight > NEAR_BOTTOM_PX) following.current = false;
        return;
      }
      lastScrollTop = box.scrollTop;
      // После события позиция уже обновлена браузером.
      requestAnimationFrame(() => {
        following.current = box.scrollHeight - box.scrollTop - box.clientHeight <= NEAR_BOTTOM_PX;
      });
    };
    const events = ['wheel', 'touchmove', 'keydown', 'scroll'] as const;
    events.forEach(ev => document.addEventListener(ev, recheck, { passive: true, capture: true }));
    return () => events.forEach(ev => document.removeEventListener(ev, recheck, { capture: true }));
  }, [endRef]);

  // Новое сообщение: своё — всегда вниз; ответ — только если человек не ушёл вверх.
  useEffect(() => {
    // Другой диалог читают с конца, как и новый.
    if (lastDialogue.current !== dialogueId) { lastDialogue.current = dialogueId; following.current = true; }
    if (lastRole === 'user') following.current = true;
    if (!following.current) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    // Своя реплика — к верху ленты (UX-10); ответ дописан — ровно как поток: верх ответа не уводим.
    if (lastRole === 'user') scrollChatToUser(endRef.current, reduced ? 'auto' : 'smooth');
    else scrollChatFollowStream(endRef.current);
  }, [endRef, messageCount, lastRole, dialogueId]);

  useEffect(() => {
    if (!following.current) return;
    scrollChatFollowStream(endRef.current);
  }, [endRef, streamingMessage]);

  return { away, jumpToEnd };
}
