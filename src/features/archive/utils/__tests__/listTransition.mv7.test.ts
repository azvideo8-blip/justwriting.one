import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { vtRowStyle, withListTransition } from '../listTransition';

// MV-7: строка ушла из списка — соседи съезжаются (View Transitions).
// Мутации:
//  (1) убрать проверку «уменьшить движение» → переход стартует при reduce → второй красный;
//  (2) снимать атрибут только в `then` (без обработчика отказа) → четвёртый красный;
//  (3) убрать `running !== transition` в release → пятый красный: оборванный переход
//      снял бы атрибут у нового, и его строки остались бы без имён;
//  (4) убрать `transition.ready.catch` → седьмой красный: пропущенный переход давал
//      unhandledrejection, а он уходит в журнал ошибок (`reportError.ts`).
type Doc = { startViewTransition?: unknown };
const root = document.documentElement;
let reduce = false;

function fakeTransition() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const finished = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { finished, ready: Promise.resolve() as Promise<void>, skipTransition: vi.fn(), resolve, reject };
}
const settle = () => new Promise(r => setTimeout(r, 0));

describe('MV-7: переход списка', () => {
  beforeEach(() => {
    reduce = false;
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion') }));
  });
  afterEach(() => {
    delete (document as Doc).startViewTransition;
    root.removeAttribute('data-list-vt');
    vi.unstubAllGlobals();
  });

  it('нет API — изменение применяется сразу, атрибута нет', () => {
    const commit = vi.fn();
    withListTransition(commit);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(root.hasAttribute('data-list-vt')).toBe(false);
  });

  it('«уменьшить движение» — сразу, переход не стартует', () => {
    reduce = true;
    const start = vi.fn();
    (document as Doc).startViewTransition = start;
    const commit = vi.fn();
    withListTransition(commit);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    expect(root.hasAttribute('data-list-vt')).toBe(false);
  });

  it('атрибут стоит до старта, изменение коммитится внутри перехода, по окончании атрибут снят', async () => {
    const tr = fakeTransition();
    const seen: string[] = [];
    const commit = vi.fn(() => { seen.push('коммит'); });
    (document as Doc).startViewTransition = vi.fn((update: () => void) => {
      seen.push(root.hasAttribute('data-list-vt') ? 'старт с атрибутом' : 'старт без атрибута');
      expect(commit).not.toHaveBeenCalled();
      update();
      return tr;
    });
    withListTransition(commit);
    expect(seen).toEqual(['старт с атрибутом', 'коммит']);
    expect(root.hasAttribute('data-list-vt')).toBe(true);
    tr.resolve();
    await settle();
    expect(root.hasAttribute('data-list-vt')).toBe(false);
  });

  it('переход отказал — атрибут всё равно снят', async () => {
    const tr = fakeTransition();
    (document as Doc).startViewTransition = vi.fn((update: () => void) => { update(); return tr; });
    withListTransition(vi.fn());
    expect(root.hasAttribute('data-list-vt')).toBe(true);
    tr.reject(new Error('InvalidStateError'));
    await settle();
    expect(root.hasAttribute('data-list-vt')).toBe(false);
  });

  it('второй переход обрывает первый; конец первого не снимает атрибут второго', async () => {
    const first = fakeTransition();
    const second = fakeTransition();
    const queue = [first, second];
    (document as Doc).startViewTransition = vi.fn((update: () => void) => { update(); return queue.shift(); });
    withListTransition(vi.fn());
    withListTransition(vi.fn());
    expect(first.skipTransition).toHaveBeenCalledTimes(1);
    first.resolve();
    await settle();
    expect(root.hasAttribute('data-list-vt'), 'оборванный переход снял атрибут у нового').toBe(true);
    second.resolve();
    await settle();
    expect(root.hasAttribute('data-list-vt')).toBe(false);
  });

  it('пропущенный переход (ready отклонён) не даёт необработанного отказа', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const tr = fakeTransition();
      const skipped = new Error('Transition was skipped');
      skipped.name = 'AbortError';
      tr.ready = Promise.reject(skipped);
      (document as Doc).startViewTransition = vi.fn((update: () => void) => { update(); return tr; });
      withListTransition(vi.fn());
      tr.resolve();
      await settle();
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('имя строки — валидный идентификатор CSS при любом id', () => {
    expect(vtRowStyle('doc_1')).toEqual({ '--vtn': 'n-doc_1' });
    expect(vtRowStyle('3f2a-11:b.c d')).toEqual({ '--vtn': 'n-3f2a-11_b_c_d' });
  });
});
