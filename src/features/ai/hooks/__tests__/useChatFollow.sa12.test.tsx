// SA-12: плавная прокрутка на каждый кусок потока тянула вниз того, кто ушёл вверх.
// UX-10: своя реплика встаёт к верху ленты; за потоком идём, пока верх ответа не дошёл до края;
// кнопка «вниз» (away/jumpToEnd). Реплика/ответ задаются разметкой: data-chat-user и сосед за ней.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { useChatFollow } from '../useChatFollow';

type Props = { count: number; role: string; stream: string; turn?: boolean };
const apiBox: { current: ReturnType<typeof useChatFollow> | null } = { current: null };

function Harness({ count, role, stream, turn }: Props) {
  const end = useRef<HTMLDivElement>(null);
  const followApi = useChatFollow(end, count, role, stream, 'd1');
  useEffect(() => { apiBox.current = followApi; });
  return (
    <div data-chat-scroll data-testid="box">
      {turn && <div data-chat-user data-testid="user" />}
      {turn && <div data-testid="answer" />}
      <div ref={end} />
    </div>
  );
}

/** Положение элемента в ленте: rect.top − rect.top ленты + её scrollTop (как считает хук). */
const place = (el: HTMLElement, top: number) => { el.getBoundingClientRect = () => ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }); };

describe('useChatFollow (SA-12)', () => {
  let scroll: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    scroll = vi.fn();
    Element.prototype.scrollTo = scroll as unknown as typeof Element.prototype.scrollTo;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const geometry = (box: HTMLElement, scrollTop: number) => {
    Object.defineProperty(box, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 600, configurable: true });
    box.scrollTop = scrollTop;
  };

  it('while streaming it uses behavior auto (never smooth) and follows at the bottom', () => {
    const { rerender } = render(<Harness count={2} role="assistant" stream="" />);
    scroll.mockClear();
    rerender(<Harness count={2} role="assistant" stream="кусок" />);
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
    expect(scroll.mock.calls.some(([o]) => o.behavior === 'smooth')).toBe(false);
  });

  it('after the reader scrolls 300 px up, new chunks do not pull the view down', () => {
    const { rerender, getByTestId } = render(<Harness count={2} role="assistant" stream="" />);
    const box = getByTestId('box');
    geometry(box, 1400 - 300); // 2000 - 1100 - 600 = 300 px от низа
    act(() => { box.dispatchEvent(new Event('wheel', { bubbles: true })); });
    scroll.mockClear();
    rerender(<Harness count={2} role="assistant" stream="кусок 1" />);
    rerender(<Harness count={2} role="assistant" stream="кусок 1 кусок 2" />);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('own message sends the view to the end (smooth without reduced motion), even after scrolling up', () => {
    const { rerender, getByTestId } = render(<Harness count={2} role="assistant" stream="" />);
    const box = getByTestId('box');
    geometry(box, 800);
    act(() => { box.dispatchEvent(new Event('wheel', { bubbles: true })); });
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="" />);
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
  });

  it('reduced motion: own message scrolls without smooth', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion'), media: q }));
    const { rerender } = render(<Harness count={2} role="assistant" stream="" />);
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="" />);
    expect(scroll.mock.calls.every(([o]) => o.behavior === 'auto')).toBe(true);
  });

  // --- UX-10 ---
  it('UX-10: своя реплика встаёт к верху ленты, а не к концу', () => {
    const { rerender, getByTestId } = render(<Harness count={2} role="assistant" stream="" turn />);
    const box = getByTestId('box');
    geometry(box, 800);
    place(box, 0);
    place(getByTestId('user'), 1500 - 800); // реплика на 1500 px от начала ленты, прокрутка 800
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="" turn />);
    expect(scroll).toHaveBeenCalledWith({ top: 1500 - 12, behavior: 'smooth' });
    expect(scroll.mock.calls.some(([o]) => o.top === 2000)).toBe(false);
  });

  it('UX-10: поток тянет вниз, пока верх ответа не дошёл до края; дальше не тянет', () => {
    const { rerender, getByTestId } = render(<Harness count={3} role="user" stream="" turn />);
    const box = getByTestId('box');
    geometry(box, 0);
    place(box, 0);
    place(getByTestId('answer'), 500);   // верх ответа на 500 px: кап = 488
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="кусок" turn />);
    expect(scroll).toHaveBeenCalledWith({ top: 488, behavior: 'auto' });
    box.scrollTop = 488;                 // верх ответа дошёл до края
    place(getByTestId('answer'), 500 - 488);
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="кусок и ещё кусок" turn />);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('UX-10: ответ короткий и целиком выше низа — идём к низу (кап не мешает)', () => {
    const { rerender, getByTestId } = render(<Harness count={3} role="user" stream="" turn />);
    const box = getByTestId('box');
    Object.defineProperty(box, 'scrollHeight', { value: 300, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 600, configurable: true });
    box.scrollTop = 0;
    place(box, 0);
    place(getByTestId('answer'), 900);
    scroll.mockClear();
    rerender(<Harness count={3} role="user" stream="к" turn />);
    expect(scroll).toHaveBeenCalledWith({ top: 300, behavior: 'auto' });
  });

  it('UX-10: «вниз» показывается, когда ушли от низа дальше порога; jumpToEnd возвращает и включает слежение', () => {
    const { rerender, getByTestId } = render(<Harness count={2} role="assistant" stream="" />);
    const box = getByTestId('box');
    geometry(box, 1400 - 500); // 500 px от низа
    act(() => { box.dispatchEvent(new Event('wheel', { bubbles: true })); }); // ушёл сам: слежение выключено
    act(() => { box.dispatchEvent(new Event('scroll', { bubbles: true })); });
    expect(apiBox.current!.away).toBe(true);
    scroll.mockClear();
    act(() => apiBox.current!.jumpToEnd());
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 2000, behavior: 'auto' }));
    expect(apiBox.current!.away).toBe(false);
    scroll.mockClear();
    rerender(<Harness count={2} role="assistant" stream="кусок" />);
    expect(scroll).toHaveBeenCalled(); // слежение включено
    geometry(box, 1400); // у низа: порог не превышен
    act(() => { box.dispatchEvent(new Event('scroll', { bubbles: true })); });
    expect(apiBox.current!.away).toBe(false);
  });
});
