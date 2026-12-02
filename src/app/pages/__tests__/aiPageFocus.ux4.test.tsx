import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RefObject } from 'react';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../../test/utils/render';
import { LanguageProvider } from '../../../shared/i18n';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

// UX-4: на компьютере фокус в поле ИИ при входе и в конце ответа; на телефоне — нет
// (автофокус поднимает клавиатуру, SA-11); чужое поле ввода фокус не теряет.
// Мутация: убрать !isMobile-ветку или зависимость от isLoading → красный.

const { navigate, pageData, layout } = vi.hoisted(() => ({
  navigate: vi.fn(),
  pageData: { consentRequired: null as string | null, isLoading: false },
  layout: { mode: 'desktop' as 'desktop' | 'mobile' },
}));

vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

// Единственное, что страница рисует сама вокруг подсказки, — AIChatMessages;
// остальные блоки и модалки заглушены, их данные здесь не важны.
const visual = { color: '#888', mono: 'E', role: { ru: 'Роль', en: 'Role' } };
vi.mock('../../../features/ai/hooks/useAIPageData', () => ({
  useAIPageData: () => new Proxy({
    dialogueList: { status: 'empty' }, activeDialogueId: null,
    selectedPersonaId: 'coach', inputText: '', pendingAttachments: [],
    messagesEndRef: { current: null }, fileInputRef: { current: null }, attachMenuRef: { current: null },
    isLoading: pageData.isLoading, streamingMessage: null, streamingReasoning: null, error: null,
    consentRequired: pageData.consentRequired,
    lastTurnScope: null, crisisActive: false, dialogue: null,
    dailyLimit: { remaining: 10, limit: 10, limitUnknown: false, reasoningRemaining: 0, reasoningLimit: 0 },
    indexingModalOpen: false, responseLength: 'standard', reasoning: false,
    proactiveHint: null, followUps: [], starters: [], allPersonas: [], displayMessages: [],
    activePersona: { id: 'coach', name: 'Coach' }, activeRole: '', headerVisual: visual,
    convPersonaName: 'Coach', convVisual: visual, MAX_INPUT_CHARS: 10_000,
  } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : vi.fn()) }),
}));
vi.mock('../../../features/ai/components/chat/AIChatSidebar', () => ({ AIChatSidebar: () => null }));
vi.mock('../../../features/ai/components/chat/AIChatHeader', () => ({ AIChatHeader: () => null }));
vi.mock('../../../features/ai/components/chat/AIChatComposer', () => ({
  AIChatComposer: ({ inputRef }: { inputRef: RefObject<HTMLTextAreaElement | null> }) => <textarea ref={inputRef} aria-label="поле" />,
}));
vi.mock('../../../features/ai/components/DocumentPickerModal', () => ({ DocumentPickerModal: () => null }));
vi.mock('../../../features/ai/components/CreatePersonaModal', () => ({ CreatePersonaModal: () => null }));
vi.mock('../../../features/ai/components/PersonaDetailModal', () => ({ PersonaDetailModal: () => null }));
vi.mock('../../../features/ai/components/MemoryManagerModal', () => ({ MemoryManagerModal: () => null }));
vi.mock('../../../features/ai/components/IndexingConsentModal', () => ({ IndexingConsentModal: () => null }));
vi.mock('../../../features/archive/components/DocumentPreview', () => ({ DocumentPreview: () => null }));
vi.mock('../../../features/ai/components/chat/noteActions', () => ({
  createNoteActions: () => ({ handleCreateNote: vi.fn(), handleApplyToNote: vi.fn() }),
}));
vi.mock('../../../features/auth/contexts/ProfileContext', () => ({ useProfile: () => ({ profile: null }) }));
vi.mock('../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: layout.mode }) }));

import { AIPage } from '../AIPage';

describe('UX-4: фокус в поле ИИ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem(STORAGE_KEYS.APP_LANGUAGE, 'ru');
    layout.mode = 'desktop';
    pageData.isLoading = false;
  });
  const ui = () => <MemoryRouter><AIPage /></MemoryRouter>;

  it('компьютер: фокус при входе и после конца ответа', () => {
    pageData.isLoading = true;
    const { rerender } = renderWithProviders(ui());
    expect(screen.getByLabelText('поле')).not.toHaveFocus(); // идёт ответ
    pageData.isLoading = false;
    rerender(<LanguageProvider>{ui()}</LanguageProvider>);
    expect(screen.getByLabelText('поле')).toHaveFocus();
  });
  it('телефон: автофокуса нет', () => {
    layout.mode = 'mobile';
    renderWithProviders(ui());
    expect(screen.getByLabelText('поле')).not.toHaveFocus();
  });
  it('компьютер: не отбирает фокус у другого поля ввода', () => {
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    pageData.isLoading = true;
    const { rerender } = renderWithProviders(ui());
    pageData.isLoading = false;
    rerender(<LanguageProvider>{ui()}</LanguageProvider>);
    expect(other).toHaveFocus();
    other.remove();
  });
});
