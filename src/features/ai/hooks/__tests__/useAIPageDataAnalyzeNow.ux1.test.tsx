import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import 'fake-indexeddb/auto';

// UX-1: «Разобрать сейчас» под приложенной неразобранной заметкой. Перед вызовом скрытие
// читается заново; отказ называется (тост); после успеха подсказка гаснет, после отказа — нет.
// Мутации: убрать noteHiddenFromAI → тест «скрытая» красный; убрать analysedTick → «успех» красный.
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

async function seed(id: string, extra: Record<string, unknown> = {}) {
  const db = await getLocalDb();
  await db.clear('aiSummaries');
  await db.put('documents', { id, title: 'Заметка', content: 'тело', lastSessionAt: 1, ...extra } as never);
  pending.length = 0;
  pending.push({ documentId: id, title: 'Заметка', content: 'тело' });
}

describe('UX-1: handleAnalyzeAttached', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('успех: разбор по строке заметки, подсказка гаснет', async () => {
    await seed('local_ux1a');
    analyze.mockImplementation(async (id: string) => {
      const db = await getLocalDb();
      await db.put('aiSummaries', { documentId: id, summary: 'суть', processedAt: 1 } as never);
      return { ok: true, indexed: 'ok' };
    });
    const { result } = renderHook(() => useAIPageData());
    await waitFor(() => expect(result.current.pendingUnanalysed).toBe(true));
    await act(async () => { await result.current.handleAnalyzeAttached(); });
    expect(analyze).toHaveBeenCalledWith('local_ux1a');
    await waitFor(() => expect(result.current.pendingUnanalysed).toBe(false));
    expect(result.current.analysingAttached).toBe(false);
    expect(toast).toHaveBeenCalledWith('ai_note_analyzed', 'success');
  });

  it('отказ называется, подсказка остаётся', async () => {
    await seed('local_ux1b');
    analyze.mockResolvedValue({ ok: false, error: 'AI_CONSENT_REQUIRED' });
    const { result } = renderHook(() => useAIPageData());
    await waitFor(() => expect(result.current.pendingUnanalysed).toBe(true));
    await act(async () => { await result.current.handleAnalyzeAttached(); });
    expect(toast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(result.current.pendingUnanalysed).toBe(true);
  });

  // Ревью UX-1 (02.12): `/ai?doc=<uuid>` прикладывает заметку постоянным номером, разбор
  // лежит под местным. Раньше она выглядела неразобранной навсегда, и каждый тап звал модель.
  it('вложение по uuid разобранной заметки — не «не разобрано», модель не зовётся', async () => {
    await seed('local_ux1d', { uuid: 'uuid-ux1d' });
    const db = await getLocalDb();
    await db.put('aiSummaries', { documentId: 'local_ux1d', summary: 'суть', processedAt: 1 } as never);
    pending.length = 0;
    pending.push({ documentId: 'uuid-ux1d', title: 'Заметка', content: 'тело' });
    const { result } = renderHook(() => useAIPageData());
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(result.current.pendingUnanalysed).toBe(false);
    await act(async () => { await result.current.handleAnalyzeAttached(); });
    expect(analyze).not.toHaveBeenCalled();
  });

  it('скрытая от ИИ после приложения заметка не разбирается', async () => {
    await seed('local_ux1c');
    const { result } = renderHook(() => useAIPageData());
    await waitFor(() => expect(result.current.pendingUnanalysed).toBe(true));
    const db = await getLocalDb();
    await db.put('documents', { id: 'local_ux1c', title: 'Заметка', content: 'тело', lastSessionAt: 1, excludedFromAI: true } as never);
    await act(async () => { await result.current.handleAnalyzeAttached(); });
    expect(analyze).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('ai_analyze_now_hidden', 'error');
  });
});
