// MV-8: заголовок строки переезжает в читалку (флаг `note_morph`, телефон).
// Мутации:
//  (1–4) убрать любое из условий в canMorph (api, reduce, chunkReady, partner) →
//        красный тест «каждое условие запрещает переезд»;
//  (5) не снимать имя со строки в колбэке → «на снимке „после“ имя только у h1»;
//  (6) не прятать уходящую читалку при возврате → «читалка спрятана до снимка»;
//  (7) не снимать атрибут после перехода → «после перехода ни атрибута, ни имён»;
//  (8) строка за краем экрана считается партнёром → «строка за экраном — кроссфейд».
import { describe, it, expect, vi, afterEach } from 'vitest';
import { canMorph, mayMorph, morph } from '../noteMorph';

describe('MV-8: можно ли переезжать', () => {
  it('всё на месте — переезд', () => {
    expect(canMorph(true, false, true, true)).toBe(true);
  });

  it('каждое условие запрещает переезд', () => {
    expect(canMorph(false, false, true, true), 'нет API').toBe(false);
    expect(canMorph(true, true, true, true), '«уменьшить движение»').toBe(false);
    expect(canMorph(true, false, false, true), 'кусок не загружен').toBe(false);
    expect(canMorph(true, false, true, false), 'партнёра нет на экране').toBe(false);
  });

  it('строка за краем экрана — кроссфейд', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    document.startViewTransition = (() => ({})) as never;
    const el = document.createElement('span');
    el.getBoundingClientRect = () => ({ top: window.innerHeight + 40, bottom: window.innerHeight + 60, height: 20 }) as DOMRect;
    expect(mayMorph(el, true)).toBe(false);
    el.getBoundingClientRect = () => ({ top: 100, bottom: 120, height: 20 }) as DOMRect;
    expect(mayMorph(el, true)).toBe(true);
    expect(mayMorph(null, true)).toBe(false);
  });
});

type Fake = { finish: () => void; before: string; namesAtSnapshot: { row: string; h1: string } };

function fakeTransition(): Fake {
  const fake: Fake = { finish: () => {}, before: '', namesAtSnapshot: { row: '', h1: '' } };
  document.startViewTransition = ((cb: () => void) => {
    const named = document.querySelector<HTMLElement>('[data-note-title="n1"]')?.style.viewTransitionName
      || document.querySelector<HTMLElement>('.reader-title')?.style.viewTransitionName;
    fake.before = named ?? '';
    cb();
    const row = document.querySelector<HTMLElement>('[data-note-title="n1"]');
    const h1 = document.querySelector<HTMLElement>('[data-testid="note-reader"] .reader-title');
    const reader = document.querySelector<HTMLElement>('[data-testid="note-reader"]');
    fake.namesAtSnapshot = {
      row: row?.style.viewTransitionName ?? '',
      h1: reader?.style.display === 'none' ? 'hidden' : (h1?.style.viewTransitionName ?? ''),
    };
    let done!: () => void;
    const finished = new Promise<void>(r => { done = r; });
    fake.finish = done;
    return { ready: Promise.reject(new Error('skipped')), finished, updateCallbackDone: Promise.resolve(), skipTransition: () => {} };
  }) as never;
  return fake;
}

const row = () => {
  const el = document.createElement('span');
  el.dataset.noteTitle = 'n1';
  document.body.append(el);
  return el;
};
const reader = () => {
  const r = document.createElement('div');
  r.dataset.testid = 'note-reader';
  const h1 = document.createElement('h1');
  h1.className = 'reader-title';
  r.append(h1);
  document.body.append(r);
  return { r, h1 };
};

describe('MV-8: переезд', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-note-vt');
  });

  it('вход: на снимке «до» имя у строки, на снимке «после» — только у h1; после — чисто', async () => {
    const fake = fakeTransition();
    const from = row();
    morph('n1', true, () => {
      expect(from.style.viewTransitionName).toBe('');
      expect(document.documentElement.hasAttribute('data-note-vt')).toBe(true);
      reader();
    });
    expect(fake.before).toBe('note-title');
    expect(fake.namesAtSnapshot).toEqual({ row: '', h1: 'note-title' });
    fake.finish();
    await Promise.resolve(); await Promise.resolve();
    expect(document.documentElement.hasAttribute('data-note-vt')).toBe(false);
    expect(document.querySelector<HTMLElement>('.reader-title')!.style.viewTransitionName).toBe('');
    expect(from.style.viewTransitionName).toBe('');
  });

  it('возврат: читалка спрятана до снимка «после», имя у строки; после — чисто', async () => {
    const fake = fakeTransition();
    const to = row();
    const { r } = reader();
    const commit = vi.fn();
    morph('n1', false, commit);
    expect(commit).toHaveBeenCalledOnce();
    expect(r.style.display).toBe('none');
    expect(fake.before).toBe('note-title');
    expect(fake.namesAtSnapshot).toEqual({ row: 'note-title', h1: 'hidden' });
    fake.finish();
    await Promise.resolve(); await Promise.resolve();
    expect(document.documentElement.hasAttribute('data-note-vt')).toBe(false);
    expect(to.style.viewTransitionName).toBe('');
  });

  it('пропущенный переход (ready отклонён) не даёт необработанного отказа', async () => {
    fakeTransition();
    row();
    const seen: unknown[] = [];
    const onRej = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', onRej);
    morph('n1', true, () => reader());
    await new Promise(r => setTimeout(r, 0));
    process.off('unhandledRejection', onRej);
    expect(seen).toEqual([]);
  });
});
