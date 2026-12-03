import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';

// UX-12: стартовые чипы и подсказки чата — из i18n (t здесь отдаёт ключ), а не из русских
// констант. Мутация: вернуть русские строки вместо t(key) → тесты красные.
const { sendMessage, prepareAttachment, searchNotes, pending, state, analyze, toast } = vi.hoisted(() => ({
  analyze: vi.fn(),
  toast: vi.fn(),
  sendMessage: vi.fn(),
  prepareAttachment: vi.fn(),
  searchNotes: vi.fn(),
  pending: [] as { documentId: string; title: string; content: string; lastSessionAt?: number | undefined }[],
  state: { dialogue: null as unknown },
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
import { getLocalDb } from '../../../../core/storage/localDb';

describe('UX-12: starters через i18n', () => {
  beforeEach(() => { vi.clearAllMocks(); pending.length = 0; prepareAttachment.mockResolvedValue(null); });

  it('по умолчанию — ключи i18n, не русский текст', () => {
    const { result } = renderHook(() => useAIPageData());
    expect(result.current.starters).toEqual(['ai_starter_day', 'ai_starter_deeper', 'ai_starter_vent']);
    // Владелец 03.12: статичных подсказок нет — подсказка-вопрос только от модели.
    expect(result.current.nextQuestion).toBeNull();
  });

  it('по темам разобранной заметки — тоже ключи (тема в параметре)', async () => {
    const db = await getLocalDb();
    await db.put('documents', { id: 'local_ux12', title: 'Заметка', content: 'тело', lastSessionAt: 1 } as never);
    await db.put('aiSummaries', { documentId: 'local_ux12', summary: 'суть', themes: ['усталость на работе', 'смысл жизни'], processedAt: 1 } as never);
    const { result } = renderHook(() => useAIPageData('local_ux12'));
    await waitFor(() => expect(result.current.starters).toEqual(['ai_starter_theme_burnout', 'ai_starter_theme_generic']));
  });
});
