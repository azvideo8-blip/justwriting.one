// UX-10: реплики человека помечены data-chat-user (по ним хук ставит реплику к верху ленты);
// кнопка «вниз» есть только когда хук сказал, что человек ушёл от низа, и зовёт обработчик.
// Мутации: убрать data-chat-user у простой реплики → первый красный; рисовать кнопку всегда → второй красный.
import type { ComponentProps } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LanguageProvider } from '../../../../../shared/i18n';
import { AIChatMessages } from '../AIChatMessages';

vi.mock('../../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../utils/analysisCoverage', () => ({ loadAnalysisCoverage: async () => null }));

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
  { role: 'user', content: 'Расскажи подробнее', type: 'chat' },
];
type Props = Partial<ComponentProps<typeof AIChatMessages>>;
const ui = (over: Props = {}) => (
  <LanguageProvider>
    <AIChatMessages {...(chatProps as unknown as ComponentProps<typeof AIChatMessages>)} displayMessages={msgs as never} {...over} />
  </LanguageProvider>
);

describe('AIChatMessages: реплика к верху и «вниз» (UX-10)', () => {
  it('каждая реплика человека помечена data-chat-user', () => {
    const { container } = render(ui());
    expect(container.querySelectorAll('[data-chat-user]')).toHaveLength(2);
  });
  it('кнопка «вниз» — только по сигналу хука, и зовёт обработчик', () => {
    const jump = vi.fn();
    const hidden = render(ui({ showJumpDown: false, onJumpDown: jump }));
    expect(screen.queryByTestId('ai-jump-down')).toBeNull();
    hidden.unmount();
    render(ui({ showJumpDown: true, onJumpDown: jump }));
    fireEvent.click(screen.getByTestId('ai-jump-down'));
    expect(jump).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('ai-jump-down')).toHaveAccessibleName('К концу разговора');
  });
});
