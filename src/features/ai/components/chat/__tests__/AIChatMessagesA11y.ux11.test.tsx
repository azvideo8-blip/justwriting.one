// UX-11: лента чата не под aria-live (скринридер читал каждый кусок потока); один скрытый
// статус «Ответ получен» после дописанного ответа; счётчик секунд — не role="status".
// Мутации: вернуть aria-live на ленту → первый красный; объявлять при любом isLoading→false
// (в том числе при ошибке) → третий красный; вернуть role="status" в ThinkingIndicator → четвёртый.
import type { ComponentProps } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LanguageProvider } from '../../../../../shared/i18n';
import { AIChatMessages } from '../AIChatMessages';
import { ThinkingIndicator } from '../ThinkingIndicator';

vi.mock('../../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

const noop = () => {};
const visual = { color: '#888', mono: 'К', role: { ru: 'Роль', en: 'Role' } };
const chatProps = {
  streamingMessage: null, streamingReasoning: null, isLoading: false, error: null, clearError: noop,
  consentRequired: null, onOpenSettings: noop, convPersonaId: 'coach', convPersonaName: 'Коуч', convVisual: visual,
  onCopyMessage: noop, onDeleteMessage: noop, onFeedback: noop, onRegenerate: noop, onSwitchVariant: noop,
  onCreateNote: noop, onForcedSearch: noop, dailyLimitRemaining: 10, followUps: [], onSuggestion: noop, starters: [],
  activeDialogueId: 'd3', activePersonaName: 'Коуч', headerVisual: visual, proactiveHint: null, setInputText: noop,
  isMobile: false, messagesEndRef: { current: null }, previewSession: null, onClosePreview: noop, setCitationPreviewSession: noop,
};


const msgs = [
  { role: 'user', content: 'Привет', type: 'chat' },
  { role: 'assistant', content: 'Здравствуй', type: 'chat' },
];
type Props = Partial<ComponentProps<typeof AIChatMessages>>;
const ui = (over: Props = {}) => (
  <LanguageProvider>
    <AIChatMessages {...(chatProps as unknown as ComponentProps<typeof AIChatMessages>)} displayMessages={msgs as never} {...over} />
  </LanguageProvider>
);

describe('AIChatMessages: доступность ленты (UX-11)', () => {
  it('лента не под aria-live; живая область одна и скрытая', () => {
    const { container } = render(ui());
    const live = Array.from(container.querySelectorAll('[aria-live]'));
    expect(live.map(el => el.getAttribute('data-testid'))).toEqual(['ai-answer-status']);
    expect(screen.getByTestId('ai-answer-status')).toHaveClass('sr-only');
    expect(screen.getByTestId('ai-answer-status')).toHaveTextContent('');
  });

  it('ответ дописан — «Ответ получен» один раз; следующий ответ объявляется снова', () => {
    const { rerender } = render(ui({ isLoading: true, streamingMessage: 'Здра' }));
    expect(screen.getByTestId('ai-answer-status').textContent).toBe('');
    rerender(ui({ isLoading: false }));
    expect(screen.getByTestId('ai-answer-status').textContent).toBe('Ответ получен');
    rerender(ui({ isLoading: true, streamingMessage: '...' }));
    rerender(ui({ isLoading: false }));
    expect(screen.getByTestId('ai-answer-status').textContent).toBe('Ответ получен\u00a0');
  });

  it('сбой вместо ответа ничего не объявляет', () => {
    // Последняя реплика — старый ответ ассистента: без `!error` сбой принимался бы за готовый ответ.
    const { rerender } = render(ui({ isLoading: true }));
    rerender(ui({ isLoading: false, error: 'сбой' }));
    expect(screen.getByTestId('ai-answer-status').textContent).toBe('');
  });

  it('счётчик секунд — не role="status"', () => {
    render(<LanguageProvider><ThinkingIndicator name="Коуч" /></LanguageProvider>);
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[aria-live]')).toBeNull();
  });
});
