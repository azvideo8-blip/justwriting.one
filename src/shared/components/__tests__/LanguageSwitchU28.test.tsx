// U-28 (решение владельца 2026-10-18): переключатель языка на телефоне — один
// общий контрол на токенах, вид «сетка с инверсией» как в десктопной вкладке
// «Редактор» (`EditorTab.tsx:220-232`). Белый цвет мимо токенов в тёплой теме
// «notion» делал контрол невидимым.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { renderWithProviders } from '../../../test/utils/render';
import { LanguageSwitch } from '../LanguageSwitch';
import { AccountProfileSection } from '../../../features/settings/components/AccountProfileSection';

let mockLayout: 'desktop' | 'mobile' = 'mobile';
vi.mock('../../../shared/hooks/useLayoutMode', () => ({
  useLayoutMode: () => ({ layoutMode: mockLayout, setLayoutMode: vi.fn() }),
}));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
let mockAuthed = true;
vi.mock('../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ isAuthenticated: mockAuthed }) }));
vi.mock('../../../core/settings/SettingsContext', () => ({
  useSettings: () => ({ openSettings: vi.fn() }),
}));
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn() };
});

const whiteClass = /(^|\s)(bg|border|text)-white\//;

describe('U-28: один контрол языка на токенах', () => {
  beforeEach(() => { cleanup(); mockLayout = 'mobile'; mockAuthed = true; });

  it('сам контрол: сетка из двух кнопок, выбранная — инверсия чернил, без белого мимо токенов', () => {
    renderWithProviders(<LanguageSwitch />);
    const grid = screen.getByTestId('language-switch');
    expect(grid.className).toContain('grid');
    expect(grid.className).toContain('grid-cols-2');
    const ru = screen.getByRole('button', { name: /Русский/ });
    const en = screen.getByRole('button', { name: /English/ });
    // В словаре тема по умолчанию — русский.
    expect(ru.className).toContain('bg-text-main');
    expect(ru.className).toContain('text-surface-base');
    expect(ru).toHaveAttribute('aria-pressed', 'true');
    expect(en.className).toContain('border-border-subtle');
    expect(en).toHaveAttribute('aria-pressed', 'false');
    for (const b of [ru, en]) {
      expect(b.className, 'цель касания стала меньше 44 px').toContain('min-h-11');
      expect(whiteClass.test(b.className), `белый мимо токенов: ${b.className}`).toBe(false);
    }
  });

  it('в «Настройки → Аккаунт» на телефоне стоит этот контрол, и белого там нет', () => {
    renderWithProviders(<AccountProfileSection userId="u1" />);
    expect(screen.getByTestId('language-switch')).toBeTruthy();
    const whites = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="language-switch"] *'))
      .filter(el => whiteClass.test(el.className));
    expect(whites.map(el => el.className), 'в контроле языка остался белый класс').toEqual([]);
  });

  // Меню 10.12 (ревью 0.11.50): «Выйти» на телефоне только здесь — цель 44 px.
  // Мутация: убрать `min-h-11` у кнопки — красный.
  it('«Выйти» в «Настройки → Аккаунт» — не меньше 44 px', () => {
    renderWithProviders(<AccountProfileSection userId="u1" />);
    expect(screen.getByRole('button', { name: /Выйти|Sign out/ }).className).toContain('min-h-11');
  });

  // Меню 10.12 (вариант А): язык ушёл из «Профиля» — у гостя он теперь только здесь.
  // Мутация: убрать `{mobileLanguage}` из карточки гостя — красный.
  it('у гостя в «Настройки → Аккаунт» на телефоне тоже есть язык', () => {
    mockAuthed = false;
    renderWithProviders(<AccountProfileSection userId="guest" />);
    expect(screen.getByTestId('language-switch')).toBeTruthy();
  });

  it('на десктопе в настройках языка нет (он в «Редакторе»)', () => {
    mockLayout = 'desktop';
    for (const authed of [true, false]) {
      cleanup(); mockAuthed = authed;
      renderWithProviders(<AccountProfileSection userId="u1" />);
      expect(screen.queryByTestId('language-switch')).toBeNull();
    }
  });
});
