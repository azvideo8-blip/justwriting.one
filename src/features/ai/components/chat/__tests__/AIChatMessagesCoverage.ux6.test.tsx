// UX-6: строка «Собеседник видит N из M заметок» стоит в пустом состоянии чата и под
// ответом по другим записям (turnScope 'wide'); под строгим ответом по заметке её нет.
// Мутации: убрать AICoverageLine из пустого состояния → первый красный; убрать условие
// lastTurnScope === 'wide' → третий красный.
import type { ComponentProps } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '../../../../../shared/i18n';
import { AIChatMessages } from '../AIChatMessages';

vi.mock('../../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../utils/analysisCoverage', () => ({ loadAnalysisCoverage: async () => ({ analysed: 2, total: 7 }) }));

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
    <AIChatMessages {...(chatProps as unknown as ComponentProps<typeof AIChatMessages>)} onOpenUnanalysed={vi.fn()} {...over} />
  </LanguageProvider>
);

describe('AIChatMessages: сколько заметок виден (UX-6)', () => {
  it('пустое состояние — строка со счётом', async () => {
    render(ui({ displayMessages: [] as never, activeDialogueId: null }));
    await waitFor(() => expect(screen.getByTestId('ai-coverage-line')).toHaveTextContent('Собеседник видит 2 из 7 заметок'));
  });
  it('под ответом по другим записям — есть; под строгим ответом по заметке — нет', async () => {
    const wide = render(ui({ displayMessages: msgs as never, lastTurnScope: 'wide' }));
    await waitFor(() => expect(screen.getByTestId('ai-coverage-line')).toBeInTheDocument());
    wide.unmount();
    render(ui({ displayMessages: msgs as never, lastTurnScope: 'note' }));
    await new Promise(r => setTimeout(r, 30));
    expect(screen.queryByTestId('ai-coverage-line')).toBeNull();
  });
});
