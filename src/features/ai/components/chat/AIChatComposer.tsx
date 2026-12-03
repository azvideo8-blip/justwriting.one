import { useEffect, type RefObject, type ChangeEvent, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
// File — вернуть вместе с пунктом «Загрузить файл» ниже.
import { Paperclip, Plus, ArrowRight, Square, X, CornerDownLeft } from 'lucide-react';
import { Button } from '../../../../shared/components/Button';
import { IconButton } from '../../../../shared/components/IconButton';
import { useLanguage } from '../../../../shared/i18n';
import { useKeyboardState } from '../../../../shared/hooks/useKeyboardState';
import { cn } from '../../../../core/utils/utils';
import { LoadingSpinner } from '../../../../shared/components/LoadingSpinner';

export interface PendingAttachment {
  title: string;
  lastSessionAt?: number | undefined;
}

export interface AIChatComposerProps {
  inputText: string;
  setInputText: (v: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  isLoading: boolean;
  /** UX-4: секунд до конца паузы между запросами; на кнопке отправки вместо «Отправить». */
  cooldownLeft?: number;
  onStop: () => void;
  onSend: () => void;
  /** MR-2: на телефоне композер стоит над панелью навигации и едет за клавиатурой. */
  isMobile: boolean;
  pendingAttachments: PendingAttachment[];
  /** Случай #31: среди приложенных есть неразобранная — поиск похожих по ней грубее. */
  attachedUnanalysed?: boolean | undefined;
  /** UX-7: чип «Какие тут могут быть версии?» — только характерам с гипотезой и не в кризисном ходе. */
  onAskHypotheses?: (() => void) | undefined;
  /** Владелец 03.12: вопрос, углубляющий последний ответ, — полупрозрачно в пустой строке; Tab вставляет. */
  ghostSuggestion?: string | null | undefined;
  /** UX-1: «Разобрать сейчас» в подсказке про неразобранную заметку; идёт разбор — кнопка занята. */
  onAnalyzeAttached?: (() => void) | undefined;
  analysingAttached?: boolean | undefined;
  removePendingAttachment: (idx: number) => void;
  onPasteAsNote: () => void;
  /** Заметка приложена, вопроса нет: «Разобрать» — строгий ход по ней. */
  onAnalyzeNote?: (() => void) | undefined;
  /** «Связать с другими записями» — широкий ход. */
  onRelateNote?: (() => void) | undefined;
  /** Есть, если последний ответ был строгим: кнопка «Посмотреть в других записях». */
  onLookWider?: (() => void) | undefined;
  attachMenuOpen: boolean;
  setAttachMenuOpen: (v: boolean) => void;
  attachMenuRef: RefObject<HTMLDivElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileUpload: (e: ChangeEvent<HTMLInputElement>) => void;  onOpenDocPicker: () => void;
  dailyLimitRemaining: number;
  dailyLimitTotal: number;
  /** SA-2: сервер не смог прочитать лимиты — локальные числа устарели. */
  quotaUnknown?: boolean;
  reasoningRemaining?: number;
  reasoningLimit?: number;
  reasoning?: boolean;
  maxInputChars: number;
  crisisActive: boolean;
  dismissCrisis: () => void;
  /** Владелец 03.12: микрофон диктовки (собирает app-слой — ai не импортирует writing). */
  micSlot?: ReactNode;
}

// The server keys the daily quota by UTC date (postgresAiContext.ts `today()`),
// so the reset is the next UTC midnight. Shown as a relative "in N h": a local
// clock time reads oddly for anyone far from UTC (a person west of it sees the
// reset «at 19:00»). Hours to the next UTC midnight, rounded up, never 0.
function quotaResetInHours(): number {
  const now = Date.now();
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now) / 3_600_000));
}

function QuotaMeter({ used, limit }: { used: number; limit: number }) {
  const remaining = Math.max(0, limit - used);
  const pct = limit > 0 ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0;
  const isWarning = remaining > 0 && remaining <= 2;
  const isDanger = remaining <= 0;

  return (
    <span className="inline-flex w-[40px] h-[3px] rounded-full bg-text-main/10 overflow-hidden shrink-0">
      <span
        className={cn(
          "h-full transition-[width]",
          isDanger ? "bg-accent-danger" : isWarning ? "bg-accent-warning" : "bg-text-main/50"
        )}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

export function AIChatComposer(props: AIChatComposerProps) {
  const {
    inputText,
    setInputText,
    inputRef,
    isLoading,
    cooldownLeft = 0,
    onStop,
    onSend,
    isMobile,
    pendingAttachments,
    attachedUnanalysed,
    onAnalyzeAttached,
    analysingAttached,
    onAskHypotheses,
    ghostSuggestion,
    removePendingAttachment,
    onPasteAsNote,
    onAnalyzeNote,
    onRelateNote,
    onLookWider,
    attachMenuOpen,
    setAttachMenuOpen,
    attachMenuRef,
    fileInputRef,
    onFileUpload,
    onOpenDocPicker,
    dailyLimitRemaining,
    dailyLimitTotal,
    quotaUnknown,
    reasoningRemaining,
    reasoningLimit,
    reasoning,
    maxInputChars,
    crisisActive,
    dismissCrisis,
    micSlot,
  } = props;
  const { t, tp, language } = useLanguage();
  const keyboard = useKeyboardState();

  // Заметка приложена, вопроса нет — приложение само спрашивает, что с ней
  // сделать; модель не зовём, пока человек не выбрал.
  const askNoteAction = pendingAttachments.length > 0 && !inputText.trim() && !isLoading && !!onAnalyzeNote;
  const single = pendingAttachments.length === 1 ? pendingAttachments[0] : undefined;
  const noteQuestion = single?.lastSessionAt
    ? t('ai_note_what_to_do', {
        title: single.title,
        date: new Date(single.lastSessionAt).toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' }),
      })
    : t('ai_note_what_to_do_plain');
  // MR-11: на телефоне цель касания не меньше 44 px (CI UX-ветки 02.12: чип версий был 30 px).
  const chipClass = `inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-brand-soft/10 border border-brand-soft/30 text-xs text-brand-soft hover:bg-brand-soft/20 transition-colors${isMobile ? ' min-h-11' : ''}`;

  const chatUsed = Math.max(0, dailyLimitTotal - dailyLimitRemaining);
  const chatWarning = dailyLimitRemaining > 0 && dailyLimitRemaining <= 2;
  const chatDanger = dailyLimitRemaining <= 0;

  const reasoningLim = reasoningLimit ?? 5;
  const reasoningRem = reasoningRemaining ?? 5;
  const reasoningUsed = Math.max(0, reasoningLim - reasoningRem);
  const reasoningWarning = reasoningRem > 0 && reasoningRem <= 2;
  const reasoningDanger = reasoningRem <= 0;

  // UI-07 review: chat and reasoning are separate server buckets. Gate BOTH the
  // input and the send button on the active mode's bucket — the send button was
  // SA-2: число, за которое сервер не ручается, не имеет права запирать доступ —
  // авторитет остаётся на сервере, он сам ответит 429.
  const outOfQuota = !quotaUnknown && (reasoning ? reasoningRem <= 0 : dailyLimitRemaining <= 0);
  const ghost = ghostSuggestion && !inputText && !isLoading && !outOfQuota ? ghostSuggestion : null;
  const isReasoningOnly = reasoning && reasoningRem <= 0 && dailyLimitRemaining > 0;
  const quotaNoticeText = isReasoningOnly
    ? t('ai_quota_reasoning_exhausted')
    : t('ai_quota_exhausted');

  // MP-4: на телефоне полоса лимита под композером теснится между капсулой и
  // вкладками, а её числа переехали в лист «⋯» шапки. Остаться здесь может
  // только предупреждение: ≤ 3 сообщений, выбитый лимит или «данные недоступны».
  const showQuotaLine = !isMobile || quotaUnknown || dailyLimitRemaining <= 3 || reasoningRem <= 3;
  // MF-7: на телефоне счётчик знаков — только у предела (> 90 %).
  const showCharCounter = !isMobile || inputText.length > maxInputChars * 0.9;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    // Пустое поле — всегда одна строка (rows={1}). Замер scrollHeight на монтировании
    // ловил поле до раскладки: подсказка переносилась по буквам, и пустой композер
    // оставался в 160 px, пока человек не начнёт печатать (CI 0.9.42, SA-4: 172 px).
    if (!inputText) { el.style.height = ''; return; }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [inputText, inputRef]);

  return (
    <>
      {crisisActive && (
        <div className="relative z-10 mx-6 mb-2 rounded-xl border border-accent-danger/30 bg-accent-danger/10 px-4 py-3">
          <div className="flex items-start gap-2">
            <span className="text-sm">🆘</span>
            <div className="flex-1 text-xs text-text-main/80 leading-relaxed">
              <p className="font-semibold mb-1">{t('ai_composer_crisis_title')}</p>
              <ul className="space-y-0.5">
                {[
                  t('ai_crisis_resource_1'),
                  t('ai_crisis_resource_2'),
                  t('ai_crisis_resource_3'),
                  t('ai_crisis_resource_4'),
                  t('ai_crisis_resource_abroad'),
                ].map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            </div>
            <button type="button" onClick={dismissCrisis} className="text-text-main/40 hover:text-text-main transition-colors" aria-label={t('ai_close')}><X size={14} /></button>
          </div>
        </div>
      )}

      <div
        className={isMobile
          ? 'relative z-10 shrink-0 px-3 pt-2 pb-2 border-t border-border-subtle'
          : 'relative z-10 px-6 py-4 border-t border-border-subtle'}
        style={isMobile ? {
          // MC-2: с клавиатурой нижняя панель убрана, поэтому её высота в отступ
          // больше не входит — капсула встаёт на 8 px над клавиатурой (или над
          // краем экрана, когда клавиатура сжала вьюпорт, а не легла поверх).
          // MF-7: без клавиатуры — 8 px: `main` уже отступает на высоту панели
          // (`pb-safe-nav`), второй раз она давала пустую полосу.
          paddingBottom: keyboard.up ? `${Math.max(8, keyboard.overlay + 8)}px` : '8px',
        } : undefined}
      >
        <div>
          {pendingAttachments.length === 0 && inputText.trim().length > 1500 && (
            <button
              type="button"
              onClick={onPasteAsNote}
              className={`mb-2 ${chipClass}`}
            >
              <Paperclip size={12} />
              {t('ai_composer_paste_as_note')}
            </button>
          )}
          {askNoteAction && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={noteQuestion}>
              <span className="text-xs text-text-main/70 mr-1">{noteQuestion}</span>
              <button type="button" onClick={onAnalyzeNote} className={chipClass}>{t('ai_note_do_analyze')}</button>
              {onRelateNote && (
                <button type="button" onClick={onRelateNote} className={chipClass}>{t('ai_note_do_relate')}</button>
              )}
            </div>
          )}
          {((onLookWider && pendingAttachments.length === 0) || onAskHypotheses) && !isLoading && (
            // MR-2: на телефоне с открытой клавиатурой (окно ниже 480 px) ряд уступает место
            // полю: 44-пиксельные чипы (MR-11) выталкивали поле под нижнюю навигацию.
            <div className={`mb-2 flex flex-wrap gap-1.5${isMobile ? ' [@media(max-height:480px)]:hidden' : ''}`}>
              {onLookWider && pendingAttachments.length === 0 && (
                <button type="button" onClick={onLookWider} className={chipClass}>
                  {t('ai_note_look_wider')}
                </button>
              )}
              {onAskHypotheses && !crisisActive && (
                <button type="button" onClick={onAskHypotheses} data-testid="ai-ask-hypotheses" className={chipClass}>
                  {t('ai_ask_hypotheses_chip')}
                </button>
              )}
            </div>
          )}
          {pendingAttachments.length > 0 && (
            <div className={`mb-2 flex flex-wrap ${isMobile ? 'gap-2' : 'gap-1.5'}`}>
              {pendingAttachments.map((att, idx) => (
                <div key={idx} className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-card border border-brand-soft/30 text-xs text-text-main/80 max-w-full">
                  <Paperclip size={12} className="text-brand-soft shrink-0" />
                  <span className="truncate max-w-[200px]">{att.title}</span>
                  <button
                    type="button"
                    onClick={() => removePendingAttachment(idx)}
                    // U-32 (ревью): на телефоне — настоящая цель 44 px внутри чипа
                    // (отрицательные поля съедают padding), а не оверлей: тот
                    // заходил на соседний чип, и тап по нему снимал чужое вложение.
                    className={`shrink-0 text-text-main/50 hover:text-text-main transition-colors${isMobile ? ' -my-3 -mr-3 flex h-11 w-11 items-center justify-center' : ''}`}
                    aria-label={t('ai_close')}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              {/* A9 (FN-2б): под одной приложенной — подсказка приложить и ту, о которой речь. */}
              {pendingAttachments.length === 1 && (
                <p className="basis-full text-xs text-text-main/50" data-testid="ai-attach-more-hint">{t('ai_attach_more_hint')}</p>
              )}
              {attachedUnanalysed && (
                <p className="basis-full flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-accent-warning" data-testid="ai-attach-unanalysed-hint">
                  <span>{t('ai_attach_unanalysed_hint')}</span>
                  {onAnalyzeAttached && (
                    <button
                      type="button"
                      onClick={onAnalyzeAttached}
                      disabled={analysingAttached === true}
                      data-testid="ai-analyze-now"
                      className={`rounded-lg border border-accent-warning/40 px-2.5 font-medium transition-colors hover:bg-accent-warning/10 disabled:opacity-60${isMobile ? ' min-h-11' : ' py-1'}`}
                    >
                      {analysingAttached ? t('ai_analyze_now_busy') : t('ai_analyze_now')}
                    </button>
                  )}
                </p>
              )}
            </div>
          )}
          {outOfQuota && (
            <div className="mb-2 px-3 py-2 rounded-xl bg-accent-warning/10 border border-accent-warning/20 text-xs text-accent-warning flex items-center justify-between">
              <span>{quotaNoticeText}</span>
            </div>
          )}
          <div className={cn(
            "flex items-end gap-2.5 p-2.5 pl-3.5 rounded-2xl bg-surface-card border border-border-subtle focus-within:border-brand-soft/40 transition-colors min-w-0",
            // SA-4: пустой композер на телефоне — одна строка, 56 px.
            isMobile && "gap-2 p-[5px] pl-[5px]"
          )}>
            <div className="relative" ref={attachMenuRef}>
              <IconButton
                onClick={() => setAttachMenuOpen(!attachMenuOpen)}
                className={cn(
                  "flex items-center justify-center rounded-lg bg-surface-elevated border border-border-subtle text-text-main/45 hover:text-text-main/70 transition-colors shrink-0",
                  isMobile ? "w-11 h-11" : "w-8 h-8"
                )}
                title={t('ai_attach')}
                label={t('ai_attach')}
                icon={<Plus size={15} />}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.md"
                className="hidden"
                onChange={onFileUpload}
              />
              {/* A3 (emil-review, хвост MQ-15): меню вложения возникало и гасло в
                  один кадр. Ключ `y` — позиционный: под reduced motion MotionConfig
                  снимает сдвиг и оставляет прозрачность (MQ-6). */}
              <AnimatePresence initial={false}>
                {attachMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 8 }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                    className="absolute bottom-full left-0 mb-2 w-48 border border-border-subtle rounded-xl shadow-xl overflow-hidden z-[var(--z-panel)] bg-surface-popup"
                  >
                  <Button
                    onClick={() => { setAttachMenuOpen(false); onOpenDocPicker(); }}
                    className="w-full text-left px-4 py-2.5 text-sm text-text-main/70 hover:text-text-main hover:bg-text-main/5 transition-colors flex items-center gap-2"
                  >
                    <Paperclip size={14} />
                    {t('ai_attach_note')}
                  </Button>
                  {/* Скрыто по решению владельца (2026-09-29): загрузка файла в чат убрана из меню.
                  <Button
                    onClick={() => { setAttachMenuOpen(false); fileInputRef.current?.click(); }}
                    className="w-full text-left px-4 py-2.5 text-sm text-text-main/70 hover:text-text-main hover:bg-text-main/5 transition-colors flex items-center gap-2"
                  >
                    <File size={14} />
                    {t('ai_upload_file')}
                  </Button>
                  */}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <textarea
              ref={inputRef}
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              // UX-3: на экранной клавиатуре Shift+Enter нет — на телефоне Enter даёт
              // перенос, отправка только кнопкой (случайный «Ввод» тратил запрос).
              enterKeyHint="enter"
              onKeyDown={e => {
                if (ghost && e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); setInputText(ghost); return; }
                if (!isMobile && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); }
              }}
              placeholder={outOfQuota ? quotaNoticeText : ghost ?? t('ai_write_placeholder')}
              aria-description={ghost ? t('ai_ghost_hint') : undefined}
              data-testid="ai-composer-input"
              // UX-4: поле живёт, пока собеседник отвечает; от двойной отправки
              // стережёт sendingRef, а кнопка в это время — «Стоп».
              disabled={outOfQuota}
              rows={1}
              className="flex-1 min-w-0 bg-transparent py-1.5 text-base text-text-main placeholder:text-text-main/40 outline-none disabled:opacity-40 resize-none overflow-y-auto max-h-40"
            />
            {ghost && (
              isMobile ? (
                // На телефоне Tab нет — вставка кнопкой в поле (цель 44 px).
                <Button onClick={() => setInputText(ghost)} aria-label={t('ai_ghost_accept')} data-testid="ai-ghost-accept"
                  className="w-11 h-11 shrink-0 flex items-center justify-center rounded-xl text-text-main/50 hover:text-text-main">
                  <CornerDownLeft size={16} aria-hidden="true" />
                </Button>
              ) : (
                <kbd aria-hidden="true" className="shrink-0 self-center px-1.5 py-0.5 rounded border border-border-subtle text-[10px] font-mono text-text-main/40">Tab</kbd>
              )
            )}
            {micSlot}
            {isLoading ? (
              <Button
                onClick={onStop}
                aria-label={t('ai_stop')}
                className={cn(
                  "flex items-center gap-2 rounded-xl shrink-0 bg-surface-elevated border border-border-subtle text-text-main/80 text-[13.5px] font-semibold hover:text-text-main transition-[color,background-color,border-color,opacity] duration-200",
                  isMobile ? "w-11 h-11 justify-center px-0" : "px-3 py-2.5 md:px-4"
                )}
              >
                <LoadingSpinner size={4} />
                <span className="hidden md:inline">{t('ai_processing')}</span>
                <Square size={13} className="fill-current" />
              </Button>
            ) : (
              <Button
                onClick={onSend}
                disabled={(!inputText.trim() && pendingAttachments.length === 0) || outOfQuota || cooldownLeft > 0}
                aria-label={cooldownLeft > 0 ? t('ai_send_cooldown_label', { sec: String(cooldownLeft) }) : t('ai_send')}
                className={cn(
                  "flex items-center gap-2 rounded-xl shrink-0 bg-gradient-to-b from-brand-soft to-brand-primary text-surface-base text-[13.5px] font-semibold shadow-[0_4px_16px_rgba(125,79,209,0.35)] disabled:opacity-40 disabled:shadow-none transition-[color,background-color,box-shadow,opacity] duration-200",
                  isMobile ? "w-11 h-11 justify-center px-0" : "px-3 py-2.5 md:px-4"
                )}
              >
                {cooldownLeft > 0 ? (
                  <span className="tabular-nums" data-testid="ai-send-cooldown">{t('ai_send_cooldown', { sec: String(cooldownLeft) })}</span>
                ) : (
                  <>
                    <span className="hidden md:inline">{t('ai_send')}</span>
                    <ArrowRight size={14} />
                  </>
                )}
              </Button>
            )}
          </div>

          <div className={cn("flex items-center gap-3.5 mt-2.5 flex-wrap", isMobile && "mt-1 text-[11px]")}>
            {/* MF-7: на телефоне — одна тихая строка остатка запросов, всегда. */}
            {isMobile && (
              <span
                data-quota-line
                className={cn(
                  'text-[12px]',
                  (reasoning ? reasoningDanger : chatDanger) ? 'text-accent-danger'
                    : (reasoning ? reasoningWarning : chatWarning) ? 'text-accent-warning' : 'text-text-main/60',
                )}
              >
                {quotaUnknown ? t('ai_quota_unavailable') : [
                  tp('ai_quota_left', dailyLimitRemaining),
                  reasoning ? tp('ai_quota_left_reasoning', reasoningRem) : '',
                ].filter(Boolean).join(' · ')}
              </span>
            )}
            {!isMobile && showQuotaLine && (
            <span className="flex items-center gap-1.5 text-[10px] font-mono text-text-main/60 flex-wrap">
              {quotaUnknown ? (
                <span>{t('ai_quota_unavailable')}</span>
              ) : (
                <>
                  <span>{t('ai_quota_chat')}</span>
                  <QuotaMeter used={chatUsed} limit={dailyLimitTotal} />
                  <b className={chatDanger ? "text-accent-danger" : chatWarning ? "text-accent-warning" : "text-text-main/60"}>
                    {dailyLimitRemaining}/{dailyLimitTotal}
                  </b>
                  <span>·</span>
                  <span>{t('ai_quota_reasoning')}</span>
                  <QuotaMeter used={reasoningUsed} limit={reasoningLim} />
                  <b className={reasoningDanger ? "text-accent-danger" : reasoningWarning ? "text-accent-warning" : "text-text-main/60"}>
                    {reasoningRem}/{reasoningLim}
                  </b>
                  {(chatDanger || reasoningDanger) && (
                    <span className="text-accent-danger ml-1">
                      ({t('ai_quota_reset_in', { hours: String(quotaResetInHours()) })})
                    </span>
                  )}
                </>
              )}
            </span>
            )}
            <div className="flex-1" />
            {showCharCounter && (<>
            <span className={cn(
              "text-[10px] font-mono",
              inputText.length > maxInputChars * 0.9 ? "text-accent-danger" : "text-text-main/60"
            )}>
              {inputText.length.toLocaleString()}/{maxInputChars.toLocaleString()}
            </span>
            <div className="w-[120px] h-[3px] rounded-full bg-border-subtle overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-brand-deep to-brand-soft transition-[width]"
                style={{ width: `${Math.min(100, (inputText.length / maxInputChars) * 100)}%` }}
              />
            </div>
            </>)}
          </div>
        </div>
      </div>
    </>
  );
}
