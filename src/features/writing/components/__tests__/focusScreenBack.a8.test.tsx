// Аудит 03.12, область 8, Н-4: «назад» (свайп iOS от края / кнопка Android) в
// дзене телефона (MobileFocusScreen) не выходит из дзена — записи в истории у
// экрана нет, «назад» уводит со страницы письма. Читалка и листы делают это
// через usePanelHistory (MB-9). Мутация (обратная — убрать хук — красный):
// `usePanelHistory(true, onExit, true)` в MobileFocusScreen.
import { describe, it, expect, vi } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';
import { MobileFocusScreen } from '../MobileFocusScreen';

vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../core/settings/WritingSettingsContext', () => ({
  useWritingSettings: () => ({ fontFamily: 'Inter', fontSize: 18 }),
}));

describe('Н-4 (аудит 03.12): «назад» в дзене телефона', () => {
  it('закрывает дзен, а не уводит со страницы письма', async () => {
    window.history.pushState({ route: '/archive' }, '');
    window.history.pushState({ route: '/' }, '');
    const onExit = vi.fn();
    render(<MobileFocusScreen onExit={onExit} />);
    act(() => { window.history.back(); });
    await waitFor(() => expect(onExit, '«назад» не закрыл дзен').toHaveBeenCalled(), { timeout: 1500 });
    expect((window.history.state as { route?: string } | null)?.route, '«назад» ушёл со страницы письма').toBe('/');
  });
});
