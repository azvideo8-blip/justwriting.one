import { useRef, useState, useEffect } from 'react';
import { Square, Mic, MicOff, Sparkles } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../../core/utils/utils';
import { useContentStore } from '../store/useContentStore';
import { useTimerStore } from '../store/useTimerStore';
import { useShallow } from 'zustand/react/shallow';
import { formatTime } from '../../../core/utils/formatTime';
import { sessionClockSeconds, timeGoalCountsDown } from '../utils/sessionModeLabels';
import { useLanguage } from '../../../shared/i18n';
import { useWritingSettings } from '../../../core/settings/WritingSettingsContext';
import { GoalPopup } from './GoalPopup';
import { IconButton } from '../../../shared/components/IconButton';
import { Button } from '../../../shared/components/Button';
import { useDictation } from '../hooks/useDictation';
import { dictationMicLabel } from '../hooks/dictationMicLabel';
import { SaveStatus, type SaveStatusKind } from './SaveStatus';
import type { DraftErrorKind } from '../hooks/useDraftCore';

const PLAY_PATH = "M8 5v14l11-7z";
const PAUSE_PATH = "M6 19h4V5H6v14zm8-14v14h4V5h-4z";

function PlayPauseIcon({ isPlaying, size = 14 }: { isPlaying: boolean; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor">
      <path d={isPlaying ? PAUSE_PATH : PLAY_PATH} />
    </svg>
  );
}

interface BottomStatsProps {
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  compact?: boolean;
  saveStatus?: SaveStatusKind | undefined;
  saveErrorKind?: DraftErrorKind | undefined;
}

export function BottomStats({ onPlay, onPause, onStop, compact, saveStatus = 'idle', saveErrorKind }: BottomStatsProps) {
  const { t } = useLanguage();
  const { isZenActive, zenModeEnabled, effectiveHeaderVisibility } = useWritingSettings();
  // Ошибка сохранения и «только локально» не прячутся в дзене: дискета живёт
  // в этой панели, и панель на 8% прозрачности съела бы сигнал (DC-W4).
  const saveNeedsAttention = saveStatus === 'error' || saveStatus === 'cloud-stale';
  const showZen = isZenActive && zenModeEnabled && !saveNeedsAttention;
  const reducedMotion = useReducedMotion();
  const { wordCount, wpm } = useContentStore(
    useShallow((s: ReturnType<typeof useContentStore.getState>) => ({
      wordCount: s.wordCount,
      wpm: s.wpm,
    }))
  );

  const { isListening, toggle, hasSupport, isVaultActive: vaultOn, aiNoticeRemaining, localEngine } = useDictation();
  // Голос уходит из сейфа открытым только через службу браузера: при распознавании
  // на устройстве (local_asr) предупреждения сейфа у микрофона нет.
  const isVaultActive = vaultOn && !localEngine;


  const { status, seconds, wordGoal, timerDuration, sessionType, timeGoalExplicit, sessionStartWords, sessionStartSeconds, setWordGoal, setTimerDuration } = useTimerStore(
    useShallow((s: ReturnType<typeof useTimerStore.getState>) => ({
      status: s.status,
      seconds: s.seconds,
      wordGoal: s.wordGoal,
      timerDuration: s.timerDuration,
      sessionType: s.sessionType,
      timeGoalExplicit: s.timeGoalExplicit,
      sessionStartWords: s.sessionStartWords,
      sessionStartSeconds: s.sessionStartSeconds,
      setWordGoal: s.setWordGoal,
      setTimerDuration: s.setTimerDuration,
    }))
  );

  const sessionWords = Math.max(0, wordCount - sessionStartWords);
  const sessionSeconds = seconds - sessionStartSeconds;
  // SP-D1: без выбранной цели часы идут вперёд и полосы времени нет.
  const countsDown = timeGoalCountsDown(sessionType, timerDuration, timeGoalExplicit);
  const clockSeconds = sessionClockSeconds(sessionType, timerDuration, sessionSeconds, timeGoalExplicit);

  const wordPct = wordGoal > 0
    ? Math.min(100, Math.round(sessionWords / wordGoal * 100))
    : 0;
  const timePct = countsDown ? Math.min(100, Math.round(sessionSeconds / timerDuration * 100)) : 0;
  const wordDone = wordGoal > 0 && sessionWords >= wordGoal;
  const timeDone = countsDown && sessionSeconds >= timerDuration;

  const [wordPopupOpen, setWordPopupOpen] = useState(false);
  const [timePopupOpen, setTimePopupOpen] = useState(false);
  const wordRef = useRef<HTMLButtonElement>(null);
  const timeRef = useRef<HTMLButtonElement>(null);

  const [wordPulse, setWordPulse] = useState(0);
  const [lastMilestone, setLastMilestone] = useState(0);

  // Milestone detection via render-phase state adjustment (not effects) —
  // fires once per upward crossing; typing backwards never re-triggers.
  const milestone = Math.floor(sessionWords / 100) * 100;
  if (milestone > lastMilestone) {
    setLastMilestone(milestone);
    if (milestone > 0 && !reducedMotion) setWordPulse(p => p + 1);
  }

  useEffect(() => {
    const id = setTimeout(() => setWordPulse(0), 600);
    return () => clearTimeout(id);
  }, [wordPulse]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('[data-goal-popup]')) return;
      if ((wordRef.current && !wordRef.current.contains(target)) ||
          (timeRef.current && !timeRef.current.contains(target))) {
        setWordPopupOpen(false);
        setTimePopupOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div
      className={cn(
        "border-t border-border-subtle bg-surface-card/50 backdrop-blur-xl flex items-center flex-nowrap h-[64px] transition-opacity duration-[400ms] ease",
        compact ? "px-3" : "px-6",
        showZen ? "opacity-[0.08] pointer-events-none" : "opacity-100 pointer-events-auto"
      )}
    >

      <div className="flex items-center gap-0 flex-1 min-w-0 overflow-hidden">
        {effectiveHeaderVisibility.totalWords && (
        <div className={cn("flex flex-col", compact ? "pr-3 mr-3" : "pr-5 mr-5")}>
          <span className="text-lg font-medium text-text-main leading-none tabular-nums whitespace-nowrap">
            {wordCount.toLocaleString()}
          </span>
          {!compact && (
            <span className="text-label text-text-main/60 tracking-wide mt-1 hidden sm:block">
              {t('header_totalWords')}
            </span>
          )}
        </div>
        )}

        {effectiveHeaderVisibility.totalWords && effectiveHeaderVisibility.sessionWords && (
          <div className="w-px self-stretch bg-border-subtle" />
        )}

        {effectiveHeaderVisibility.sessionWords && (
        <Button
          ref={wordRef}
          variant="ghost"
          size="sm"
          onClick={() => { setWordPopupOpen(!wordPopupOpen); setTimePopupOpen(false); }}
          aria-label={t('goal_popup_words_title')}
          aria-expanded={wordPopupOpen}
          aria-haspopup="dialog"
          className={cn(
            "group flex flex-col rounded-xl text-left transition-colors hover:bg-text-main/[0.04]",
            compact ? "pr-3 mr-3 px-2 py-1" : "pr-5 mr-5 px-3 py-1.5"
          )}
        >
          <div className="flex items-baseline gap-1.5 leading-none">
            <span
              className={cn(
                "text-lg font-medium leading-none tabular-nums whitespace-nowrap",
                wordDone ? "text-accent-success" : "text-text-main",
                wordPulse > 0 && !reducedMotion && "milestone-pulse"
              )}
              key={wordPulse}
            >
              {sessionWords}
            </span>
            {wordGoal > 0 && (
              <span className={cn("text-xs", wordDone ? "text-accent-success/60" : "text-text-main/60")}>
                / {wordGoal}
              </span>
            )}
            {!compact && (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none"
                className="text-text-main/60 group-hover:text-text-main transition-colors self-center mb-0.5">
                <path d="M5 2v4M3 4l2 2 2-2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
              </svg>
            )}
          </div>
          {/* D-14: полоса слов меряется целью в словах, поэтому и условие её —
              `wordGoal`, а не `countsDown` (условие обратного отсчёта времени). */}
          {!compact && wordGoal > 0 && (
            <div className="w-20 h-[3px] rounded-full bg-border-subtle mt-1.5">
              <motion.div
                initial={{ width: 0 }}
                className={cn("h-[3px] rounded-full", wordDone ? "bg-accent-success progress-glow" : "bg-gradient-to-r from-brand-primary to-brand-soft progress-glow")}
                animate={{ width: `${wordPct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
            </div>
          )}
          {!compact && (
            <span className="text-label text-text-main/60 tracking-wide mt-1 hidden sm:block">
              {t('header_sessionWords')}
            </span>
          )}
        </Button>
        )}

        {effectiveHeaderVisibility.sessionWords && effectiveHeaderVisibility.sessionTime && (
          <div className="w-px self-stretch bg-border-subtle" />
        )}

        {effectiveHeaderVisibility.sessionTime && (
        <Button
          ref={timeRef}
          variant="ghost"
          size="sm"
          onClick={() => { setTimePopupOpen(!timePopupOpen); setWordPopupOpen(false); }}
          aria-label={t('goal_popup_time_title')}
          aria-expanded={timePopupOpen}
          aria-haspopup="dialog"
          className={cn(
            "group flex flex-col rounded-xl text-left transition-colors hover:bg-text-main/[0.04]",
            compact ? "pr-3 mr-3 px-2 py-1" : "pr-5 mr-5 px-3 py-1.5"
          )}
        >
          <div className="flex items-baseline gap-1.5 leading-none">
            <span className={cn("text-lg font-medium leading-none tabular-nums whitespace-nowrap", timeDone ? "text-accent-success" : "text-text-main")}>
              {formatTime(clockSeconds)}
            </span>
            {countsDown && (
              <span className={cn("text-xs", timeDone ? "text-accent-success/60" : "text-text-main/60")}>
                {timeDone ? t('goal_time_done') : t('goal_time_remaining')}
              </span>
            )}
          </div>
          {!compact && countsDown && (
            <div className="w-20 h-[3px] rounded-full bg-border-subtle mt-1.5">
              <motion.div
                initial={{ width: 0 }}
                className={cn("h-[3px] rounded-full", timeDone ? "bg-accent-success progress-glow" : "bg-gradient-to-r from-brand-primary to-brand-soft progress-glow")}
                animate={{ width: `${timePct}%` }}
                transition={{ type: 'spring', stiffness: 120, damping: 20 }}
              />
            </div>
          )}
          {!compact && (
            <span className="text-label text-text-main/60 tracking-wide mt-1 hidden sm:block">
              {countsDown
                ? `${t('goal_time_of')} ${Math.round(timerDuration / 60)} ${t('goal_time_min')}`
                : t('header_time')}
            </span>
          )}
        </Button>
        )}

        {effectiveHeaderVisibility.sessionTime && effectiveHeaderVisibility.wpm && (
          <div className="w-px self-stretch bg-border-subtle" />
        )}

        {effectiveHeaderVisibility.wpm && (
        <div className={cn("flex flex-col", compact ? "ml-1" : "ml-2")}>
          {/* Точка — просто отметка скорости, одного фирменного цвета: оценка
              «медленно/быстро» словом и цветом владельцу не нужна. */}
          <div className="flex items-center gap-1.5 leading-none whitespace-nowrap">
            <div
              aria-hidden="true"
              className="w-2 h-2 rounded-full shrink-0 bg-brand-soft transition-shadow duration-500"
              style={{ boxShadow: status === 'writing' && wpm > 0 ? '0 0 10px var(--brand-soft)' : 'none' }}
            />
            <span className="text-lg font-medium text-text-main tabular-nums">{wpm}</span>
          </div>
          {!compact && (
            <span className="text-label text-text-main/60 tracking-wide mt-1 hidden sm:block">
              {t('header_wpm')}
            </span>
          )}
        </div>
        )}
      </div>

      <div className="flex items-center gap-2 ml-2 shrink-0">
        <div className="w-px h-6 bg-border-subtle" />
        <div className="flex items-center gap-1 bg-text-main/[0.04] rounded-xl px-1 py-0.5">
        <SaveStatus saveStatus={saveStatus} saveErrorKind={saveErrorKind} />
        {hasSupport && (
          <IconButton
            data-tour="mic"
            onClick={toggle}
            aria-label={dictationMicLabel(isListening, isVaultActive, aiNoticeRemaining !== null, t)}
            className={cn(
              "w-8 h-8 flex items-center justify-center transition-colors shrink-0 rounded-lg",
              isListening
                ? "text-accent-danger bg-accent-danger/10 animate-pulse"
                : "text-text-main hover:bg-text-main/5"
            )}
            label={dictationMicLabel(isListening, isVaultActive, aiNoticeRemaining !== null, t)}
            icon={
              <span className="relative flex items-center justify-center">
                {isListening ? <MicOff size={14} /> : <Mic size={14} />}
                {aiNoticeRemaining !== null && !isListening && (
                  <Sparkles size={8} className="absolute -top-1 -right-1 text-accent-warning" aria-hidden="true" />
                )}
              </span>
            }
          />
        )}
        <IconButton
          onClick={status === 'writing' ? onPause : onPlay}
          aria-label={status === 'writing' ? t('pause') : t('play')}
          className={cn(
            "w-8 h-8 flex items-center justify-center transition-colors shrink-0",
            status === 'writing'
              ? "text-accent-warning hover:bg-accent-warning/10"
              : "text-text-main hover:bg-text-main/5"
          )}
          label={status === 'writing' ? t('pause') : t('play')}
          icon={<PlayPauseIcon isPlaying={status === 'writing'} />}
        />
        <IconButton
          onClick={onStop}
          disabled={status === 'idle'}
          aria-label={t('stop')}
          className={cn(
            "w-8 h-8 flex items-center justify-center transition-colors shrink-0",
            status !== 'idle'
              ? "text-accent-danger hover:bg-accent-danger/10"
              : "text-text-main/60 cursor-not-allowed"
          )}
          label={t('stop')}
          icon={<Square size={14} />}
        />
        </div>
      </div>

        {wordPopupOpen && (
          <GoalPopup 
            open={wordPopupOpen}
            onClose={() => setWordPopupOpen(false)}
            title={t('goal_popup_words_title')}
            type="words"
            presets={[250, 500, 1000, 1500, 2000].map(p => ({ value: p, label: String(p) }))}
            current={wordGoal}
            onSelect={v => { setWordGoal(v, wordCount); setWordPopupOpen(false); }}
            onClear={() => { setWordGoal(0, wordCount); setWordPopupOpen(false); }}
            onClearLabel={t('goal_popup_clear')}
            placeholder="1000"
            triggerRef={wordRef}
            width="w-[210px]"
          />
        )}
        {timePopupOpen && (
          <GoalPopup
            open={timePopupOpen}
            onClose={() => setTimePopupOpen(false)}
            title={t('goal_popup_time_title')}
            type="time"
            presets={[15, 25, 30, 60].map(p => ({ value: p * 60, label: `${p}${t('goal_time_min')}` }))}
            current={Math.round(timerDuration / 60)}
            currentGoal={Math.round(timerDuration / 60)}
            onSelect={v => { setTimerDuration(v); setTimePopupOpen(false); }}
            onClear={() => { setTimerDuration(0); setTimePopupOpen(false); }}
            onClearLabel={t('goal_popup_clear')}
            placeholder="30"
            triggerRef={timeRef}
            width="w-[210px]"
          />
        )}
     </div>
  );
}
