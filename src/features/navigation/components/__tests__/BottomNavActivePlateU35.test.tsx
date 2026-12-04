// U-35 (решение владельца 2026-10-18, Q-6): активная вкладка нижней панели —
// плашка-инверсия, как активный пункт боковой панели десктопа (`Sidebar.tsx:42-51`),
// а не просто жирная подпись.
// MV-5: плашка — один постоянный слой панели, который едет под активную вкладку
// (`--i` — её номер, `--n` — число колонок; раскладка и езда — `.bnav` в index.css).
// Слой — единственный <span> прямо в панели: класса у него нет, чтобы имя не легло в стартовый кусок.
// Мутации:
//  (1) вернуть условный <span> внутри кнопки вместо слоя панели → «один слой» красный;
//  (2) убрать `key={tabs.length}` у слоя → «смена числа вкладок» красный;
//  (3) убрать `hidden` у слоя → «активной вкладки нет» красный;
//  (4) `transition: all` у `.bnav > span` в index.css → «только transform» красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { BottomNav } from '../BottomNav';

const auth = vi.hoisted(() => ({ value: { isGuest: false, loading: false, user: { uid: 'u1' } as { uid: string } | null } }));
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k }),
}));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => auth.value }));
vi.mock('../../../../app/useLoginModal', () => ({ useLoginModal: () => ({ openLoginModal: vi.fn() }) }));
vi.mock('../../../../core/sync/useSyncStatus', () => ({
  useSyncStatus: () => ({ status: 'synced', pendingCount: 0, aiStorePendingCount: 0, aiStoreDeadCount: 0 }),
}));
vi.mock('../../../../shared/activity/useActivityLogStore', () => ({
  useActivityLogStore: (cb: (s: { entries: unknown[]; setPanelOpen: (v: boolean) => void }) => unknown) =>
    cb({ entries: [], setPanelOpen: vi.fn() }),
}));

const ui = (path: string) => (
  <MemoryRouter initialEntries={[path]}>
    <BottomNav />
  </MemoryRouter>
);
const nav = () => screen.getByTestId('mobile-bottom-nav');
const plates = () => nav().querySelectorAll<HTMLElement>(':scope > span');
const plate0 = () => plates()[0]!;
const tab = (name: string) => screen.getByRole('button', { name });

describe('U-35 / MV-5: активная вкладка — плашка-инверсия, один слой', () => {
  beforeEach(() => {
    auth.value = { isGuest: false, loading: false, user: { uid: 'u1' } };
  });

  it('плашка стоит под активной вкладкой, текст вкладки инвертирован', () => {
    render(ui('/archive'));
    const active = tab('nav_notes_short');
    expect(active).toHaveAttribute('aria-current', 'page');
    expect(active.className).toContain('text-surface-base');
    expect(plates()).toHaveLength(1);
    const plate = plate0();
    expect(plate).toHaveAttribute('aria-hidden', 'true');
    expect(plate.hidden).toBe(false);
    // «Заметки» — вторая из четырёх.
    expect(nav().style.getPropertyValue('--i')).toBe('1');
    expect(nav().style.getPropertyValue('--n')).toBe('4');
    // Цель касания не уменьшилась, неактивные — прежнего цвета.
    expect(active.className).toContain('min-w-16');
    expect(tab('nav_write').className).toContain('text-text-main/60');
    expect(tab('nav_write')).not.toHaveAttribute('aria-current');
  });

  it('один слой при любой активной вкладке: он не в кнопке и переезжает, а не создаётся заново', () => {
    render(ui('/'));
    const plate = plate0();
    expect(plate.parentElement).toBe(nav());
    expect(nav().style.getPropertyValue('--i')).toBe('0');
    for (const [name, i] of [['nav_profile_short', '3'], ['nav_ai_short', '2'], ['nav_notes_short', '1'], ['nav_write', '0']] as const) {
      fireEvent.click(tab(name));
      expect(tab(name)).toHaveAttribute('aria-current', 'page');
      expect(nav().style.getPropertyValue('--i')).toBe(i);
      expect(plates()).toHaveLength(1);
      expect(plate0(), 'слой пересоздан — езды не будет').toBe(plate);
    }
  });

  it('смена числа вкладок (вход стал известен) — слой новый: встаёт на место без езды', () => {
    auth.value = { isGuest: false, loading: true, user: null };
    const { rerender } = render(ui('/me'));
    const before = plate0();
    expect(nav().style.getPropertyValue('--n')).toBe('3');
    expect(nav().style.getPropertyValue('--i')).toBe('2');

    auth.value = { isGuest: false, loading: false, user: { uid: 'u1' } };
    rerender(ui('/me'));
    expect(nav().style.getPropertyValue('--n')).toBe('4');
    expect(nav().style.getPropertyValue('--i')).toBe('3');
    expect(plates()).toHaveLength(1);
    expect(plate0(), 'тот же слой поехал бы с третьей колонки на четвёртую').not.toBe(before);
  });

  it('активной вкладки нет — плашка скрыта; «Войти» у гостя активной не бывает', () => {
    auth.value = { isGuest: true, loading: false, user: null };
    render(ui('/settings'));
    expect(plates()).toHaveLength(1);
    expect(plate0().hidden).toBe(true);
    fireEvent.click(tab('nav_login'));
    expect(tab('nav_login')).not.toHaveAttribute('aria-current');
    expect(plate0().hidden).toBe(true);
    fireEvent.click(tab('nav_notes_short'));
    expect(plate0().hidden).toBe(false);
    expect(nav().style.getPropertyValue('--i')).toBe('1');
  });

  it('слой едет только через transform, 240 мс, кривая проекта', () => {
    const css = readFileSync('src/index.css', 'utf8');
    const rule = /\.bnav > span \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(rule).toContain('transform: translateX(calc(var(--i, 0) * 100%));');
    expect(rule.match(/transition:[^;]*;/g)).toEqual(['transition: transform 240ms var(--ease-out-strong);']);
  });
});
