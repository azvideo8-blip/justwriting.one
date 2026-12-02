import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';

// Ревью UX-4 (02.12): поле живёт во время ответа. Набранное за это время не затирается
// ни возвращённой репликой при сбое/остановке, ни подсказкой в паузу. Мутация: вернуть
// `setInputText(text)` / `setInputText(overrideText)` → тесты красные.
const { sendMessage, prepareAttachment, searchNotes, pending, state, analyze, toast } = vi.hoisted(() => ({
  analyze: vi.fn(),
  toast: vi.fn(),
  sendMessage: vi.fn(),
  prepareAttachment: vi.fn(),
  searchNotes: vi.fn(),
  pending: [] as { documentId: string; title: string; content: string; lastSessionAt?: number | undefined }[],
  state: { dialogue: null as unknown, cooldown: 0 },
}));

vi.mock('../useAIChat', () => ({
  useAIChat: () => ({
    dialogue: state.dialogue,
    isLoading: false,
    streamingMessage: '',
    streamingReasoning: '',
    error: null,
    consentRequired: null,
    sendMessage,
    prepareAttachment,
    stop: vi.fn(),
    regenerateLast: vi.fn(),
    crisisActive: false,
    dismissCrisis: vi.fn(),
    clearError: vi.fn(),
    triggerForcedSearch: vi.fn(),
    lastTurnScope: null,
    cooldownLeft: state.cooldown,
  }),
}));
vi.mock('../../utils/noteRetriever', () => ({ searchNotes }));
vi.mock('../useDailyLimit', () => ({ useDailyLimit: () => ({}) }));
vi.mock('../useDialogueManager', () => ({
  useDialogueManager: () => ({
    dialogueList: { status: 'empty' },
    activeDialogueId: 'dlg_1',
    setActiveDialogueId: vi.fn(),
    showArchived: false,
    setShowArchived: vi.fn(),
    loadDialogues: vi.fn().mockResolvedValue(undefined),
    handleRenameDialogue: vi.fn(),
    handleArchive: vi.fn(),
    handleUnarchive: vi.fn(),
    handleDelete: vi.fn(),
    handleExport: vi.fn(),
  }),
}));
vi.mock('../usePersonaManager', () => ({
  usePersonaManager: () => ({
    selectedPersonaId: 'coach',
    setSelectedPersonaId: vi.fn(),
    customPersonas: [],
    createPersonaOpen: false,
    setCreatePersonaOpen: vi.fn(),
    detailPersona: null,
    setDetailPersona: vi.fn(),
    loadCustomPersonas: vi.fn().mockResolvedValue(undefined),
    allPersonas: [],
    openPersonaDetail: vi.fn(),
  }),
}));
vi.mock('../useAttachmentManager', () => ({
  useAttachmentManager: () => ({
    docPickerOpen: false,
    setDocPickerOpen: vi.fn(),
    attachMenuOpen: false,
    setAttachMenuOpen: vi.fn(),
    pendingAttachments: pending,
    setPendingAttachments: vi.fn(),
    fileInputRef: { current: null },
    attachMenuRef: { current: null },
    removePendingAttachment: vi.fn(),
    handlePasteAsNote: vi.fn(),
    handleDocSelect: vi.fn(),
    handleFileUpload: vi.fn(),
  }),
}));
vi.mock('../../../auth/hooks/useAdminStatus', () => ({ useAdminStatus: () => ({ isAdmin: false }) }));
vi.mock('../../constants/personaVisuals', () => ({ personaVisual: () => ({}), usePersonaRole: () => '' }));
vi.mock('../../services/AIDialogueService', () => ({ AIDialogueService: { cleanupEmpty: vi.fn().mockResolvedValue(0) } }));
vi.mock('../../services/AIChatMemoryService', () => ({ AIChatMemoryService: { cleanupDuplicates: vi.fn() } }));
vi.mock('../../services/AIProfileFacetService', () => ({ AIProfileFacetService: { getAll: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../services/AIService', () => ({ AIService: { chat: vi.fn().mockResolvedValue({ ok: false, error: 'off' }) } }));
vi.mock('../../utils/embeddingIndexer', () => ({ indexPending: vi.fn() }));
vi.mock('../../../../core/data', () => ({ DataProvider: {} }));
vi.mock('../../../../core/auth', () => ({ getCurrentUser: () => ({ uid: 'u1' }), onAuthStateChange: () => () => {} }));
vi.mock('../../../../core/ai/indexingConsent', () => ({
  getIndexingConsent: () => 'granted',
  setIndexingConsent: vi.fn(),
  INDEXING_CONSENT_VERSION: 1,
}));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../../services/NoteAnalysisService', () => ({ NoteAnalysisService: { analyze } }));
vi.mock('../../../../shared/components/ConfirmDialog', () => ({
  useConfirmDialog: () => ({ confirm: vi.fn(), alert: vi.fn(), prompt: vi.fn() }),
}));

import { useAIPageData } from '../useAIPageData';
import { useChatDraftStore } from '../../store/useChatDraftStore';

describe('ревью UX-4: набранное во время ответа не теряется', () => {
  beforeEach(() => { vi.clearAllMocks(); useChatDraftStore.getState().clearAll(); pending.length = 0; state.cooldown = 0; });

  it('отправка не удалась (стоп, сеть) — набранное за время ответа остаётся после возвращённой реплики', async () => {
    let finish!: (v: string | null) => void;
    sendMessage.mockImplementation(() => new Promise<string | null>(r => { finish = r; }));
    const { result, unmount } = renderHook(() => useAIPageData());
    act(() => result.current.setInputText('первая мысль'));
    let sent!: Promise<void>;
    act(() => { sent = result.current.handleSendMessage(); });
    expect(result.current.inputText).toBe('');
    act(() => result.current.setInputText('вторая, набранная во время ответа'));
    await waitFor(() => expect(sendMessage).toHaveBeenCalled());
    await act(async () => { finish(null); await sent; });
    expect(result.current.inputText).toBe('первая мысль\n\nвторая, набранная во время ответа');
    unmount();
  });

  it('пустое поле при сбое — возвращается только отправленное', async () => {
    sendMessage.mockResolvedValue(null);
    const { result, unmount } = renderHook(() => useAIPageData());
    act(() => result.current.setInputText('одна мысль'));
    await act(async () => { await result.current.handleSendMessage(); });
    expect(result.current.inputText).toBe('одна мысль');
    unmount();
  });

  // Ревью UX-9: вложение пролежало в черновике, заметку за это время поправили — модели
  // уходит текущий текст. Мутация: убрать обновление через prepareAttachment → красный.
  it('вложение из черновика уходит с текущим текстом заметки, вставленный текст — как есть', async () => {
    pending.push({ documentId: 'local_n1', title: 'Заметка', content: 'старый текст' });
    pending.push({ documentId: 'pasted-1', title: 'Вставка', content: 'вставленное' });
    prepareAttachment.mockImplementation(async (id: string) => (id === 'local_n1' ? { title: 'Заметка', content: 'новый текст', lastSessionAt: 5 } : null));
    sendMessage.mockResolvedValue('dlg_1');
    const { result, unmount } = renderHook(() => useAIPageData());
    act(() => result.current.setInputText('вопрос'));
    await act(async () => { await result.current.handleSendMessage(); });
    const blocks = (sendMessage.mock.calls[0]?.[1] as { blocks: { documentId: string; content: string }[] }).blocks;
    expect(blocks.map(b => [b.documentId, b.content])).toEqual([['local_n1', 'новый текст'], ['pasted-1', 'вставленное']]);
    unmount();
  });

  it('подсказка в паузу не затирает набранное, а в пустое поле — ложится', async () => {
    state.cooldown = 7;
    const { result, unmount } = renderHook(() => useAIPageData());
    act(() => result.current.setInputText('своё'));
    await act(async () => { await result.current.handleSendMessage('Подсказка'); });
    expect(result.current.inputText).toBe('своё');
    act(() => result.current.setInputText(''));
    await act(async () => { await result.current.handleSendMessage('Подсказка'); });
    expect(result.current.inputText).toBe('Подсказка');
    expect(sendMessage).not.toHaveBeenCalled();
    unmount();
  });
});
