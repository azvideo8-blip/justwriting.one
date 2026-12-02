import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { knownData } from '../../../shared/loadState';
import { AIDialogueService } from '../services/AIDialogueService';
import { AIProfileFacetService } from '../services/AIProfileFacetService';
import { AIChatMemoryService } from '../services/AIChatMemoryService';
import { AIService } from '../services/AIService';
import { useAiLimitStore } from '../store/useAiLimitStore';
import { useToast } from '../../../shared/components/Toast';
import { useConfirmDialog } from '../../../shared/components/ConfirmDialog';
import { getLocalDb } from '../../../core/storage/localDb';
import { useAIChat } from '../hooks/useAIChat';
import { useDailyLimit } from '../hooks/useDailyLimit';
import { useAdminStatus } from '../../auth/hooks/useAdminStatus';
import { personaVisual, usePersonaRole } from '../constants/personaVisuals';
import { reportError } from '../../../shared/errors/reportError';
import { runMutation } from '../../../shared/mutationResult';

import { useDialogueManager } from './useDialogueManager';
import { usePersonaManager } from './usePersonaManager';
import { useAttachmentManager } from './useAttachmentManager';
import { getCurrentUser } from '../../../core/auth';
import { getChatExtrasEnabled } from '../../../core/ai/chatExtrasPreference';
import { DataProvider } from '../../../core/data';
import { getIndexingConsent, setIndexingConsent, INDEXING_CONSENT_VERSION } from '../../../core/ai/indexingConsent';
import { indexPending } from '../utils/embeddingIndexer';
import { looksLikeNoteSearch, legacyNoteHidden } from '../utils/aiChatTransport';
import { attachedTurn } from '../utils/attachedNoteFormat';
import { citesHiddenNote } from '../utils/hiddenNoteIds';
import { noteHiddenFromAI, findNoteRow, isPastedAttachmentId } from '../utils/isExcludedFromAI';
import { loadAnalysedIds } from '../utils/retrieval/docSnapshot';
import { NoteAnalysisService } from '../services/NoteAnalysisService';
import { aiErrorToText } from '../../../shared/ai/aiErrorUtils';
import { useLanguage } from '../../../shared/i18n';
import { noteMetaFor } from '../utils/noteMeta';
import { followUpKey } from '../utils/followUpKey';
import { useChatFollow } from './useChatFollow';
import { useSaveInsight } from './useSaveInsight';
import { useChatDraftSync } from './useChatDraftSync';
import { HYPOTHESIS_ASK_PHRASE } from '../../../shared/ai/hypothesisRule';
import { chatDraftKey, useChatDraftStore } from '../store/useChatDraftStore';

type ResponseLength = 'short' | 'standard' | 'detailed';
type StarterSpec = { key: string; params?: Record<string, string> };

const MAX_INPUT_CHARS = 10_000;
const EMPTY_MESSAGES: readonly never[] = [];

// UX-12: стартовые чипы и подсказки по умолчанию — через i18n (ключи ai_starter_* / ai_followup_*).
const CHAT_STARTER_KEYS = ['ai_starter_day', 'ai_starter_deeper', 'ai_starter_vent'] as const;
const CHAT_FOLLOW_UP_KEYS = ['ai_followup_more', 'ai_followup_what_to_do', 'ai_followup_angle'] as const;

export function useAIPageData(linkedDocId?: string, draftFacetId?: string, openInsights?: () => void) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { confirm: confirmDialog, alert: alertDialog, prompt: promptDialog } = useConfirmDialog();

  const [inputText, setInputText] = useState('');
  const [responseLength, setResponseLength] = useState<ResponseLength>('standard');
  const [reasoning, setReasoning] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const initRef = useRef(false);

  const dailyLimit = useDailyLimit();

  const dialogueManager = useDialogueManager({ confirmDialog });
  const {
    dialogueList,
    activeDialogueId,
    setActiveDialogueId,
    showArchived,
    setShowArchived,
    loadDialogues,
    openDialogueById,
    handleRenameDialogue,
    handleArchive,
    handleUnarchive,
    handleDelete,
    handleExport,
  } = dialogueManager;
  // Активный разговор ищем в последнем известном списке: при сбое перечитывания он остаётся.
  const dialogues = useMemo(() => knownData(dialogueList)?.active ?? [], [dialogueList]);

  const personaManager = usePersonaManager();
  const {
    selectedPersonaId,
    setSelectedPersonaId,
    customPersonas,
    createPersonaOpen,
    setCreatePersonaOpen,
    detailPersona,
    setDetailPersona,
    loadCustomPersonas,
    allPersonas,
    openPersonaDetail,
  } = personaManager;

  const {
    dialogue,
    isLoading,
    cooldownLeft,
    streamingMessage,
    streamingReasoning,
    error,
    consentRequired,
    sendMessage,
    prepareAttachment,
    stop,
    regenerateLast,
    crisisActive,
    dismissCrisis,
    clearError,
    triggerForcedSearch,
    lastTurnScope,
  } = useAIChat(activeDialogueId, selectedPersonaId, responseLength, reasoning);

  const attachmentManager = useAttachmentManager({
    prepareAttachment,
    sendMessage,
    activeDialogueId,
    setActiveDialogueId,
    loadDialogues,
    alertDialog,
    inputText,
    setInputText,
  });
  const {
    docPickerOpen,
    setDocPickerOpen,
    attachMenuOpen,
    setAttachMenuOpen,
    pendingAttachments,
    setPendingAttachments,
    fileInputRef,
    attachMenuRef,
    removePendingAttachment,
    handlePasteAsNote,
    handleDocSelect,
    handleFileUpload,
  } = attachmentManager;

  const { isAdmin } = useAdminStatus();

  useEffect(() => {
    useAiLimitStore.getState().setAdmin(isAdmin);
  }, [isAdmin]);

  // UX-9: недописанное переживает уход со страницы и переход между разговорами.
  useChatDraftSync({ dialogueId: activeDialogueId, inputText, setInputText, pendingAttachments, setPendingAttachments });

  const handleNewDialogue = useCallback(() => {
    // «Новый разговор» — чистый лист: черновик нового стираем, черновик покидаемого остаётся за ним.
    useChatDraftStore.getState().setDraft(chatDraftKey(getCurrentUser()?.uid, null), { text: '', attachments: [] });
    setActiveDialogueId(null);
    setInputText('');
    setPendingAttachments([]);
  }, [setActiveDialogueId, setPendingAttachments]);

  const [proactiveHint, setProactiveHint] = useState<string | null>(null);
  const proactiveShownRef = useRef(false);


  // null — показываем подсказки по умолчанию на языке интерфейса; иначе — от модели / по темам заметки.
  const [customFollowUps, setFollowUps] = useState<string[] | null>(null);
  const lastFollowUpKeyRef = useRef('');
  const [customStarters, setStarters] = useState<StarterSpec[] | null>(null);
  const followUps = useMemo(() => customFollowUps ?? CHAT_FOLLOW_UP_KEYS.map(k => t(k)), [customFollowUps, t]);
  const starters = useMemo(() => (customStarters ?? CHAT_STARTER_KEYS.map((key): StarterSpec => ({ key }))).map(s => t(s.key, s.params)), [customStarters, t]);

  useEffect(() => {
    void (async () => {
      if (!linkedDocId) {
        setStarters(null);
        return;
      }
      try {
        const db = await getLocalDb();
        // HA-3 (дейлик 26.11): тема скрытой от ИИ заметки не предлагается — по клику она ушла бы модели.
        if (await noteHiddenFromAI(linkedDocId)) {
          setStarters(null);
          return;
        }
        // DA-4: ссылка может нести постоянный номер, а свод лежит под локальным id строки.
        const row = await findNoteRow(linkedDocId);
        const summary = row ? await db.get('aiSummaries', row.id) : undefined;
        if (summary && summary.themes?.length) {
          const themes = summary.themes;
          const dynamicStarters = themes.slice(0, 3).map((theme: string) => {
            const lc = theme.toLowerCase();
            if (lc.includes('выгоран') || lc.includes('устал') || lc.includes('стресс') || lc.includes('работ')) {
              return { key: 'ai_starter_theme_burnout' };
            }
            if (lc.includes('отношен') || lc.includes('семь') || lc.includes('друг') || lc.includes('любов')) {
              return { key: 'ai_starter_theme_relations' };
            }
            if (lc.includes('творчеств') || lc.includes('иде') || lc.includes('проект') || lc.includes('книг')) {
              return { key: 'ai_starter_theme_creative' };
            }
            if (lc.includes('страх') || lc.includes('тревог') || lc.includes('беспокойств')) {
              return { key: 'ai_starter_theme_anxiety' };
            }
            return { key: 'ai_starter_theme_generic', params: { theme } };
          });
          setStarters(dynamicStarters);
        } else {
          setStarters(null);
        }
      } catch (e) {
        console.warn('[useAIPageData] failed to load custom starters:', e);
        setStarters(null);
      }
    })();
  }, [linkedDocId]);

  // Диалоги с другого устройства приезжают фоновым проходом — перечитать список.
  useEffect(() => {
    const reload = () => { void loadDialogues(); };
    window.addEventListener('ai-data-pulled', reload);
    return () => window.removeEventListener('ai-data-pulled', reload);
  }, [loadDialogues]);

  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    setTimeout(() => {
      void loadDialogues();
      void AIDialogueService.cleanupEmpty().then(n => { if (n > 0) void loadDialogues(); });
      void AIChatMemoryService.cleanupDuplicates();
      void loadCustomPersonas();
      if (!proactiveShownRef.current) {
        proactiveShownRef.current = true;
        void (async () => {
          try {
            const lastShown = localStorage.getItem('proactive_last_shown');
            if (lastShown && (Date.now() - parseInt(lastShown, 10)) < 86_400_000) return;
            const facets = await AIProfileFacetService.getAll();
            const now = Date.now();
            const dayMs = 86_400_000;
            const faded = facets
              .filter(f => f.lastAt !== undefined && f.noteCount >= 3 && (now - f.lastAt) > 14 * dayMs && (now - f.lastAt) < 90 * dayMs)
              .sort((a, b) => (b.noteCount ?? 0) - (a.noteCount ?? 0))
              .slice(0, 1);
            if (faded.length > 0) {
              const f = faded[0]!;
              const daysAgo = Math.round((now - f.lastAt) / dayMs);
              setProactiveHint(`Тема «${f.label}» была активна ${daysAgo} дн. назад — хочешь вернуться к ней?`);
              localStorage.setItem('proactive_last_shown', String(Date.now()));
            }
          } catch { /* non-critical */ }
        })();
      }
    }, 0);
    if (linkedDocId) void prepareAttachment(linkedDocId).then(p => {
      // Дата заметки обязана доехать: без неё ссылка в запросе получала сегодняшнюю.
      if (p) setPendingAttachments([{ documentId: linkedDocId, title: p.title, content: p.content, lastSessionAt: p.lastSessionAt }]);
    }).catch(e => reportError(e, { action: 'useAIPageData/prepareAttachment', documentId: linkedDocId }));
  }, [loadDialogues, loadCustomPersonas, linkedDocId, prepareAttachment, setPendingAttachments]);

  const draftFacetHandledRef = useRef(false);
  useEffect(() => {
    if (!draftFacetId || draftFacetHandledRef.current) return;
    draftFacetHandledRef.current = true;
    void (async () => {
      try {
        const facet = (await AIProfileFacetService.getAll()).find(f => f.id === draftFacetId);
        if (!facet) return;
        setSelectedPersonaId('cbt');
        handleNewDialogue();
        setInputText(
          `Давай разберём тему «${facet.label}». Вот что я про неё писал — помоги увидеть паттерн и что с этим делать.`
        );

        const noteIdsToUse = facet.primaryNoteIds && facet.primaryNoteIds.length > 0
          ? facet.primaryNoteIds
          : facet.noteIds;

        const db = await getLocalDb();
        const docs = await Promise.all(
          noteIdsToUse.map(async id => {
            try {
              const doc = await db.get('documents', id);
              return { id, lastSessionAt: doc?.lastSessionAt ?? 0 };
            } catch {
              return { id, lastSessionAt: 0 };
            }
          })
        );
        // Sort descending by lastSessionAt (most-recent first)
        docs.sort((a, b) => b.lastSessionAt - a.lastSessionAt);
        const sortedIds = docs.map(d => d.id).slice(0, 5);

        const notes: { documentId: string; title: string; content: string; lastSessionAt?: number | undefined }[] = [];
        for (const noteId of sortedIds) {
          try {
            const p = await prepareAttachment(noteId);
            if (p) notes.push({ documentId: noteId, title: p.title, content: p.content, lastSessionAt: p.lastSessionAt });
          } catch (e) {
            reportError(e, { action: 'useAIPageData/prepareAttachment', documentId: noteId });
          }
        }
        setPendingAttachments(notes);
      } catch (e) {
        reportError(e, { action: 'use_ai_page_data_draft_facet' });
      }
    })();
  }, [draftFacetId, prepareAttachment, handleNewDialogue, setSelectedPersonaId, setPendingAttachments]);

  const executeSendMessage = useCallback(async (text: string, overrideText?: string, opts?: { forceWide?: boolean; question?: string }) => {
    // Прикрепляет заметку только человек. Автоприкрепление по словам «посмотри…
    // записи» искало по самому корню («запис») и цепляло случайную заметку —
    // в том числе к кнопке «Посмотри в других моих записях» (удалено в 0.9.25).
    let attaches = [...pendingAttachments];

    // Заметка без вопроса: модель не зовём — над полем ввода приложение само
    // спрашивает, что с ней сделать (кнопки «Разобрать» / «Связать…»).
    if (attaches.length > 0 && !text.trim()) return;

    const prevPending = pendingAttachments;
    if (overrideText === undefined) setInputText('');
    setPendingAttachments([]);
    // Ревью UX-9: вложение могло пролежать в черновике, пока заметку правили, — модели
    // уходит текущий текст, а не снимок на момент прикладывания. Вставленный текст — как
    // есть; скрытую или выброшенную заметку prepareAttachment не отдаёт, её отсекает
    // сборка контекста (hideExcludedNotes), как и прежде; сбой чтения — прежний снимок.
    attaches = await Promise.all(attaches.map(async a => {
      if (isPastedAttachmentId(a.documentId)) return a;
      try {
        const fresh = await prepareAttachment(a.documentId);
        return fresh ? { ...a, ...fresh } : a;
      } catch {
        return a;
      }
    }));

    let id: string | null;
    if (attaches.length > 0) {
      const firstLocalDocId = attaches.find(a => a.documentId.startsWith('local_'))?.documentId;

      // Вопрос уходит отдельно от текста заметки (режим хода и контекст строятся
      // по нему), название и дата — в правило строгого хода.
      const noteMeta = attaches.length === 1
        ? noteMetaFor(attaches[0]!)
        : { title: attaches.map(a => a.title).join('», «'), date: '' };
      const sendOpts = { question: text, noteMeta, ...(opts?.forceWide ? { forceWide: true } : {}) };

      const totalChars = attaches.reduce((s, a) => s + a.content.length, 0);
      const fits = totalChars <= 9000;
      // DE-3: шапка `[#id · дата]` стоит над каждым маркером, и в ходе, где тело
      // не влезло: по ней транспорт ставит прошлой заметке дату (DG-1). S-63:
      // вопрос идёт за разделителем и в «не влезает» — иначе ход «маркер +
      // вопрос» неотличим от старого «маркер + тело».
      const display = attachedTurn(
        fits ? attaches : attaches.map(a => ({ documentId: a.documentId, title: a.title, lastSessionAt: a.lastSessionAt })),
        text,
      );
      id = await sendMessage(display, { blocks: attaches, ...(firstLocalDocId ? { documentId: firstLocalDocId } : {}) }, undefined, undefined, sendOpts);
    } else {
      id = await sendMessage(text, undefined, undefined, undefined, opts?.forceWide || opts?.question
        ? { ...(opts.forceWide ? { forceWide: true } : {}), ...(opts.question ? { question: opts.question } : {}) }
        : undefined);
    }

    if (id) {
      if (!activeDialogueId) {
        // UX-9: набранное, пока шёл ответ, едет под id созданного разговора, а не теряется.
        const uid = getCurrentUser()?.uid;
        useChatDraftStore.getState().moveDraft(chatDraftKey(uid, null), chatDraftKey(uid, id));
        setActiveDialogueId(id);
      }
      await loadDialogues();
    } else {
      // Ревью UX-4: поле живёт во время ответа — набранное за это время не затирается
      // возвращённой репликой, а встаёт после неё; приложенное за это время — тоже.
      if (overrideText === undefined) setInputText(cur => (cur.trim() ? `${text}\n\n${cur}` : text));
      if (prevPending.length > 0) {
        setPendingAttachments(cur => [...prevPending, ...cur.filter(a => !prevPending.some(p => p.documentId === a.documentId))]);
      }
    }
  }, [pendingAttachments, sendMessage, prepareAttachment, activeDialogueId, setActiveDialogueId, loadDialogues, setInputText, setPendingAttachments]);

  const [indexingModalOpen, setIndexingModalOpen] = useState(false);
  const pendingSearchActionRef = useRef<(() => Promise<void>) | null>(null);

  const checkIndexingConsentOrProceed = useCallback(async (action: () => Promise<void>, text?: string) => {
    const uid = getCurrentUser()?.uid;
    const consentState = getIndexingConsent(uid);
    const isSearch = text ? looksLikeNoteSearch(text) : true;
    if (consentState === 'unanswered' && isSearch) {
      pendingSearchActionRef.current = action;
      setIndexingModalOpen(true);
      return;
    }
    await action();
  }, []);

  const handleGrantIndexingConsent = useCallback(async () => {
    setIndexingModalOpen(false);
    const uid = getCurrentUser()?.uid;
    setIndexingConsent(uid, 'granted');
    if (uid) {
      try {
        await DataProvider.updateProfile(uid, {
          indexingConsentAt: new Date(),
          indexingConsentVersion: INDEXING_CONSENT_VERSION,
        });
      } catch { /* ignore */ }
    }
    void indexPending();
    const action = pendingSearchActionRef.current;
    pendingSearchActionRef.current = null;
    if (action) await action();
  }, []);

  const handleRefuseIndexingConsent = useCallback(async () => {
    setIndexingModalOpen(false);
    const uid = getCurrentUser()?.uid;
    setIndexingConsent(uid, 'refused');
    const action = pendingSearchActionRef.current;
    pendingSearchActionRef.current = null;
    if (action) await action();
  }, []);

  const handleSendMessage = useCallback(async (overrideText?: string, opts?: { forceWide?: boolean; question?: string }) => {
    const text = (overrideText ?? inputText).trim();
    if ((!text && pendingAttachments.length === 0) || isLoading) return;
    // UX-4: пауза показана на кнопке; тап по подсказке в паузу кладёт её в поле, а не
    // спорит красной ошибкой.
    if (cooldownLeft > 0) {
      // Набранное человеком подсказка не затирает (ревью UX-4).
      if (overrideText !== undefined) setInputText(cur => (cur.trim() ? cur : overrideText));
      return;
    }

    if (looksLikeNoteSearch(text) || opts?.forceWide) {
      await checkIndexingConsentOrProceed(async () => {
        await executeSendMessage(text, overrideText, opts);
      }, text);
    } else {
      await executeSendMessage(text, overrideText, opts);
    }
  }, [inputText, pendingAttachments, isLoading, cooldownLeft, setInputText, executeSendMessage, checkIndexingConsentOrProceed]);

  const handleTriggerForcedSearch = useCallback(async (query: string) => {
    await checkIndexingConsentOrProceed(async () => {
      await triggerForcedSearch(query);
    }, query);
  }, [checkIndexingConsentOrProceed, triggerForcedSearch]);

  // Случай #31 (владелец 30.11): приложенная заметка не разобрана — приложение само
  // говорит, что поиск по другим записям будет точнее после разбора. Модель это
  // не говорит: она забывает или повторяет в каждом ходе. Сбой чтения — молчим.
  const [pendingUnanalysed, setPendingUnanalysed] = useState(false);
  // UX-1: «Разобрать сейчас» прямо под вложением — тот же разбор для памяти ИИ, что в архиве.
  const [analysingAttached, setAnalysingAttached] = useState(false);
  const [analysedTick, setAnalysedTick] = useState(0);
  useEffect(() => {
    const ids = pendingAttachments.map(a => a.documentId).filter(id => !isPastedAttachmentId(id));
    let alive = true;
    // Ревью UX-1: вложение может нести постоянный номер (uuid, `/ai?doc=`), а разборы
    // лежат под местным — сверка через строку заметки, иначе разобранная «не разобрана».
    const unanalysedOf = async (analysed: Set<string>) => {
      for (const id of ids) {
        if (analysed.has(id)) continue;
        const row = await findNoteRow(id);
        if (!row || !analysed.has(row.id)) return true;
      }
      return false;
    };
    (ids.length === 0 ? Promise.resolve(false) : loadAnalysedIds().then(unanalysedOf)).then(
      unanalysed => { if (alive) setPendingUnanalysed(unanalysed); },
      (e: unknown) => { reportError(e, { action: 'useAIPageData/pendingUnanalysed' }); if (alive) setPendingUnanalysed(false); },
    );
    return () => { alive = false; };
  }, [pendingAttachments, analysedTick]);

  const handleAnalyzeAttached = useCallback(async () => {
    if (analysingAttached) return;
    setAnalysingAttached(true);
    try {
      const analysed = await loadAnalysedIds();
      for (const att of pendingAttachments) {
        const id = att.documentId;
        if (!id || isPastedAttachmentId(id) || analysed.has(id)) continue;
        // Скрытие читаем заново: заметку могли скрыть уже после того, как её приложили.
        // Нет строки или сбой чтения — не разбираем (analyze сверит скрытие ещё раз, согласие — сервер).
        const row = await findNoteRow(id);
        // Ревью UX-1: разбор лежит под местным номером — уже разобрана, модель не зовём.
        if (row && analysed.has(row.id)) continue;
        if (!row || await noteHiddenFromAI(id)) { showToast(t('ai_analyze_now_hidden'), 'error'); break; }
        const res = await NoteAnalysisService.analyze(row.id);
        if (!res.ok) {
          showToast(aiErrorToText(res.error, { t, isLoggedIn: !!getCurrentUser() }), 'error');
          break;
        }
        showToast(res.indexed === 'daily' || res.indexed === 'rate' ? t('ai_note_analyzed_index_limit') : t('ai_note_analyzed'),
          res.indexed === 'daily' || res.indexed === 'rate' ? 'warning' : 'success');
      }
    } catch (e) {
      reportError(e, { action: 'useAIPageData/analyzeAttached' }, 'warning');
      showToast(t('ai_error_server'), 'error');
    } finally {
      setAnalysingAttached(false);
      setAnalysedTick(n => n + 1);
    }
  }, [analysingAttached, pendingAttachments, showToast, t]);

  const handleSuggestion = (text: string) => { void handleSendMessage(text); };

  // Кнопки при приложенной заметке и под строгим ответом. «Связать…» и
  // «Посмотреть в других записях» открывают широкий ход (turnScope).
  const handleAnalyzeNote = () => { void handleSendMessage('Разбери эту заметку'); };
  // UX-7: прямая просьба о версиях — каноническая фраза, как у «Посмотреть в других записях».
  const handleAskHypotheses = () => { void handleSendMessage(HYPOTHESIS_ASK_PHRASE); };
  const handleRelateNote = () => { void handleSendMessage('Как эта заметка связана с другими моими записями?', { forceWide: true }); };
  // Случай #31 (30.11): кнопка раньше подменяла вопрос последним вопросом
  // человека (R3-049), и ветка «другие записи» (aiChatContext, DLG-Q7) его не
  // узнавала — поиск не запускался вовсе. Текст кнопки и есть просьба: запрос
  // строится из самой заметки.
  const handleLookWider = () => {
    void handleSendMessage('Посмотри в других моих записях — как это связано?', { forceWide: true });
  };

  const handleFeedback = async (value: 'up' | 'down') => {
    if (value === 'up') {
      const saved = await AIChatMemoryService.addManual('preference', 'Пользователю понравился такой ответ (тон/подход) — продолжать в этом духе.', activeDialogueId ?? undefined);
      if (saved) showToast(t('ai_feedback_up_ok'), 'success');
      else showToast(t('error_generic_action'), 'error');
    } else {
      const reason = (await promptDialog({
        title: t('ai_feedback_prompt_title'),
        message: t('ai_feedback_prompt_message'),
        placeholder: t('ai_feedback_prompt_placeholder'),
      }))?.trim() ?? '';
      const text = reason
        ? `Пользователю не нравится в ответе: ${reason}. Скорректировать стиль.`
        : 'Пользователю не понравился такой ответ (тон/подход) — скорректировать стиль.';
      const saved = await AIChatMemoryService.addManual('preference', text, activeDialogueId ?? undefined);
      if (saved) showToast(reason ? t('ai_feedback_down_reason_ok', { reason }) : t('ai_feedback_down_ok'), 'success');
      else showToast(t('error_generic_action'), 'error');
    }
  };

  // DI-5: обработчик в своём файле — итог через useServiceAction, храповик
  // rawSuccessToasts не растёт.
  const { handleSaveInsight, busy: saveInsightBusy, visible: insightsButtonVisible, crisisIndexes: insightCrisisIndexes } = useSaveInsight(dialogue, openInsights);

  const handleRegenerate = async () => {
    await regenerateLast();
    await loadDialogues();
  };

  const handleSwitchVariant = async (delta: number) => {
    const id = activeDialogueId ?? dialogue?.id;
    if (!id) return;
    const msgs = displayMessages;
    let aiIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m && m.role === 'assistant' && m.type !== 'system') { aiIdx = i; break; }
    }
    if (aiIdx < 0) return;
    const msg = msgs[aiIdx];
    if (!msg?.variants || msg.variants.length <= 1) return;
    const currentIdx = msg.variantIndex ?? msg.variants.length - 1;
    const newIdx = Math.max(0, Math.min(msg.variants.length - 1, currentIdx + delta));
    if (newIdx === currentIdx || !msg.id) return;
    await AIDialogueService.switchVariant(id, msg.id, newIdx);
    await loadDialogues();
  };

  const handleSetResponseLength = useCallback(async (length: ResponseLength) => {
    const prev = responseLength;
    setResponseLength(length);
    const did = activeDialogueId ?? dialogue?.id;
    if (!did) return;
    // NB-7: запись не прошла — тумблер возвращается на прежнее значение,
    // отказ назван error через runMutation (из шапки вызов идёт через void).
    await runMutation({ showToast, t }, 'ai_update_response_length', async () => {
      await AIDialogueService.updateResponseLength(did, length, reasoning);
      await loadDialogues();
    }, { successText: null, onFailure: () => setResponseLength(prev) });
  }, [activeDialogueId, dialogue, reasoning, responseLength, loadDialogues, showToast, t]);

  const handleSetReasoning = useCallback(async (value: boolean) => {
    if (value) {
      const ok = await confirmDialog({
        title: t('ai_reasoning_mode_confirm_title'),
        // D-7: число берётся из того же лимита, который действительно действует
        // (сервер отдаёт свой в заголовке ответа), иначе окно врёт про квоту.
        message: t('ai_reasoning_mode_confirm_message', {
          limit: useAiLimitStore.getState().reasoningLimit,
        }),
        confirmLabel: t('ai_reasoning_mode_confirm_label'),
        destructive: false,
      });
      if (!ok) return;
    }
    const prev = reasoning;
    setReasoning(value);
    const did = activeDialogueId ?? dialogue?.id;
    if (!did) return;
    // NB-7: отказ записи — тумблер назад и error через runMutation.
    await runMutation({ showToast, t }, 'ai_update_reasoning', async () => {
      await AIDialogueService.updateResponseLength(did, responseLength, value);
      await loadDialogues();
    }, { successText: null, onFailure: () => setReasoning(prev) });
  }, [activeDialogueId, dialogue, responseLength, reasoning, loadDialogues, confirmDialog, t, showToast]);

  const handleCopyMessage = (text: string) => {
    void navigator.clipboard?.writeText(text);
  };

  const handleDeleteMessage = async (index: number) => {
    const id = activeDialogueId ?? dialogue?.id;
    if (!id) return;
    // S-29: удаляем по id реплики — позиция из списка экрана может разойтись с
    // записью в базе, а тумбстоун без id слияние не учтёт и ответ вернётся.
    const messageId = (dialogue ?? dialogues.find(d => d.id === activeDialogueId))?.messages[index]?.id;
    if (!messageId) return;
    const ok = await confirmDialog({
      title: t('ai_delete_message_confirm_title'),
      message: t('ai_delete_message_confirm_message'),
    });
    if (!ok) return;
    await AIDialogueService.deleteMessage(id, messageId);
    await loadDialogues();
  };

  const activeDialogue = dialogue ?? dialogues.find(d => d.id === activeDialogueId) ?? null;
  // Смена персоны, пришедшая с другого устройства, становится выбором и здесь:
  // иначе шапка показывала прежнюю, а следующий ход шёл от её имени. Срабатывает
  // только на смену персоны САМОГО диалога — собственный выбор не откатывает.
  const dialoguePersonaId = activeDialogue?.personaId;
  // Случай #30 (30.2): метка «прежней» персоны бралась с первого показа — если разговор
  // уже загружен к монтированию (вернулись на страницу ИИ), выбор оставался по
  // умолчанию («группа»): шапка разговора показывала ТА, а ход уходил от группы.
  // Первое появление персоны разговора — тоже смена.
  const prevDialoguePersonaRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevDialoguePersonaRef.current;
    prevDialoguePersonaRef.current = dialoguePersonaId;
    if (dialoguePersonaId && dialoguePersonaId !== prev && dialoguePersonaId !== selectedPersonaId) {
      setSelectedPersonaId(dialoguePersonaId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- реагируем только на персону диалога
  }, [dialoguePersonaId]);
  const displayMessages = activeDialogue?.messages ?? EMPTY_MESSAGES;

  const activePersona = allPersonas.find(p => p.id === selectedPersonaId) ?? allPersonas[0];
  const activeRole = usePersonaRole(selectedPersonaId, activePersona?.name ?? '');
  const headerVisual = personaVisual(selectedPersonaId, activePersona?.name ?? '');
  const convPersonaId = activeDialogue?.personaId ?? selectedPersonaId;
  const convPersonaName = activeDialogue?.personaName ?? activePersona?.name ?? '';
  const convVisual = personaVisual(convPersonaId, convPersonaName);

  useEffect(() => {
    let nextVal = activeDialogue?.responseLength ?? 'standard';
    let nextReasoning = activeDialogue?.reasoning ?? false;
    if (nextVal === 'reasoning' as unknown as ResponseLength) {
      nextVal = 'standard';
      nextReasoning = true;
    }
    void Promise.resolve().then(() => {
      setResponseLength(curr => curr !== nextVal ? nextVal : curr);
      setReasoning(curr => curr !== nextReasoning ? nextReasoning : curr);
    });
  }, [activeDialogue]);

  const { away: chatAway, jumpToEnd: jumpChatToEnd } = useChatFollow(messagesEndRef, displayMessages.length, displayMessages[displayMessages.length - 1]?.role, streamingMessage, activeDialogueId);

  useEffect(() => {
    const { key, lastAssistant, fresh } = followUpKey(displayMessages);
    if (key === lastFollowUpKeyRef.current) return;
    lastFollowUpKeyRef.current = key;
    if (!lastAssistant) return;
    if (!fresh) { void Promise.resolve().then(() => setFollowUps(null)); return; }
    // EA-18: служебный запрос подсказок — только если человек их не выключил.
    if (!getChatExtrasEnabled(getCurrentUser()?.uid)) return;
    // Приёмка ai-privacy (security-review, Vuln 3): подсказки шлют модели начало
    // последнего ответа — если он цитирует скрытую заметку, запрос не делаем.
    // Не прочиталась база — тоже не делаем: «нет ответа» не значит «не скрыта».
    // Тема диалога — скрытая заметка (в том числе старый диалог без номера темы,
    // S-63 legacyNoteHidden) — тоже не шлём.
    const dlg = activeDialogue;
    void (async () => {
      const db = await getLocalDb();
      if (dlg && await legacyNoteHidden(dlg, db)) return true;
      // Дейлик 02.12 Н-2: тема разговора с другого устройства — по общему uuid (как
      // dialogueCitesHidden и legacyNoteHidden), иначе чужой местный номер = «скрыто».
      return citesHiddenNote(lastAssistant, () => db.getAll('documents'), dlg?.documentUuid ?? dlg?.documentId);
    })().catch(() => true).then(blocked => {
      if (blocked) { setFollowUps(null); return; }
      void AIService.chat({
        personaId: 'coach',
        callType: 'follow_up',
        messages: [{ role: 'user', content: `Предложи 3 коротких варианта следующего сообщения пользователя (1-5 слов каждое, по-русски, как будто пользователь пишет собеседнику). Контекст — последний ответ ИИ:\n\n${lastAssistant.slice(0, 800)}\n\nОтветь ТОЛЬКО JSON-массивом строк, без пояснений.` }],
      }).then(res => {
        if (res.ok && res.text) {
          try {
            const parsed = JSON.parse(res.text);
            if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(s => typeof s === 'string')) {
              setFollowUps(parsed.slice(0, 3));
              return;
            }
          } catch { /* fall through to static */ }
        }
        setFollowUps(null);
      }).catch(() => setFollowUps(null));
    });
  }, [displayMessages, activeDialogue]);

  return {
    dialogueList, activeDialogueId, setActiveDialogueId,
    selectedPersonaId, setSelectedPersonaId,
    showArchived, setShowArchived,
    customPersonas,
    inputText, setInputText,
    docPickerOpen, setDocPickerOpen,
    createPersonaOpen, setCreatePersonaOpen,
    detailPersona, setDetailPersona,
    attachMenuOpen, setAttachMenuOpen,
    messagesEndRef, fileInputRef, attachMenuRef,
    dialogue,
    isLoading, cooldownLeft,
    streamingMessage,
    streamingReasoning,
    error,
    consentRequired,
    clearError,
    stop,
    pendingAttachments, pendingUnanalysed, analysingAttached, handleAnalyzeAttached, removePendingAttachment, handlePasteAsNote,
    lastTurnScope, handleAnalyzeNote, handleRelateNote, handleLookWider, handleAskHypotheses,
    chatAway, jumpChatToEnd,
    handleSuggestion, handleFeedback, handleRegenerate, handleSwitchVariant,
    handleSaveInsight, saveInsightBusy, insightsButtonVisible, insightCrisisIndexes,
    crisisActive, dismissCrisis,
    dailyLimit,
    loadDialogues, openDialogueById, loadCustomPersonas,
    handleSendMessage, handleNewDialogue, handleArchive, handleUnarchive, handleDelete, handleExport,
    handleDocSelect, handleCopyMessage, handleDeleteMessage, handleFileUpload,
    triggerForcedSearch: handleTriggerForcedSearch,
    indexingModalOpen,
    handleGrantIndexingConsent,
    handleRefuseIndexingConsent,
    allPersonas, openPersonaDetail,
    activeDialogue, displayMessages,
    activePersona, activeRole, headerVisual,
    convPersonaId, convPersonaName, convVisual,
    handleSetResponseLength, handleSetReasoning, handleRenameDialogue,
    responseLength,
    reasoning,
    proactiveHint,
    followUps,
    starters,
    MAX_INPUT_CHARS,
  };
}
