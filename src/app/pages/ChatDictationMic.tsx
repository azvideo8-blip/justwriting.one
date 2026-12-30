import { lazy, Suspense, useState, type Dispatch, type SetStateAction } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { IconButton } from '../../shared/components/IconButton';
import { useLanguage } from '../../shared/i18n';
import { useToast } from '../../shared/components/Toast';
import { cn } from '../../core/utils/utils';
import { getCurrentUser } from '../../core/auth';
import { dismissVoiceNotice, useGuardedSpeechInput, voiceNoticeDecision } from '../../features/writing/hooks/useGuardedSpeechInput';
import type { VoiceNotice } from '../../features/writing/components/MobileVoiceNoticeSheet';
import { offerSpokenCopy } from '../../features/writing/hooks/useDictation';

const MobileVoiceNoticeSheet = lazy(() => import('../../features/writing/components/MobileVoiceNoticeSheet').then(m => ({ default: m.MobileVoiceNoticeSheet })));

/** Сказанное дописывается в конец поля через пробел; пустое поле — как есть. */
export function appendSpoken(cur: string, spoken: string): string {
  const s = spoken.trim();
  if (!s) return cur;
  return cur.trim() ? `${cur.trimEnd()} ${s}` : s;
}

/**
 * Владелец 03.12: микрофон в поле разговора с ИИ, как на главной. Те же
 * предупреждения про голос и сейф (useGuardedSpeechInput; на телефоне — лист
 * MF-5, старт в том же нажатии ради iOS) — в варианте «chat»: без слов про пунктуацию,
 * и согласием на неё на главной не считаются. Пунктуации нет: текст ложится в поле,
 * человек правит и отправляет сам — лишнего запроса к ИИ диктовка здесь не тратит.
 * Живет в app-слое: ai не может импортировать writing.
 */
export function ChatDictationMic({ isMobile, setInputText }: {
  isMobile: boolean;
  setInputText: Dispatch<SetStateAction<string>>;
}) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const session = useGuardedSpeechInput({
    variant: 'chat',
    onSessionEnd: text => setInputText(cur => appendSpoken(cur, text)),
    // Ушли из чата посреди записи — поля уже нет: сказанное отдаётся тостом с копированием.
    onUnmountText: text => offerSpokenCopy(showToast, t, text, 'voice_left_screen_copy'),
  });
  const { isListening, liveText, interimText, hasSupport, isVaultActive } = session;
  const [notice, setNotice] = useState<VoiceNotice | null>(null);

  if (!hasSupport) return null;

  const onMic = () => {
    if (isListening || !isMobile) { void session.toggleListening(); return; }
    const local = session.localEngine;
    const decision = voiceNoticeDecision(getCurrentUser()?.uid ?? null, isVaultActive, 'chat', local);
    if (decision === 'start') { void session.toggleListening({ noticeHandled: true, local }); return; }
    setNotice({ vault: decision === 'vault', remaining: null, chat: true, local: session.localEngine });
  };
  const onRecord = (dismiss: boolean) => {
    const local = notice?.local === true;
    if (dismiss) dismissVoiceNotice(getCurrentUser()?.uid ?? null, 'chat', local);
    setNotice(null);
    void session.toggleListening({ noticeHandled: true, local });
  };

  const heard = `${liveText} ${interimText}`.trim();
  // Голос уходит из сейфа открытым только через службу браузера: при распознавании
  // на устройстве (local_asr) предупреждения сейфа у микрофона нет.
  const label = isListening ? t('voice_stop') : isVaultActive && !session.localEngine ? `${t('voice_start')} (${t('voice_vault_badge')})` : t('voice_start');
  return (
    <div className="relative shrink-0">
      {isListening && heard && (
        <p data-testid="ai-dictation-live" className="absolute bottom-full right-0 mb-3 w-64 max-w-[70vw] rounded-xl bg-surface-elevated border border-border-subtle px-3 py-2 text-sm text-text-main/80 shadow-lg">
          {heard}
        </p>
      )}
      <IconButton
        onClick={onMic}
        data-testid="ai-dictation-mic"
        aria-pressed={isListening}
        title={label}
        label={label}
        className={cn(
          'flex items-center justify-center rounded-xl border transition-colors',
          isMobile ? 'w-11 h-11' : 'w-9 h-9',
          isListening
            ? 'border-accent-danger bg-accent-danger/10 text-accent-danger'
            : 'border-border-subtle text-text-main/50 hover:text-text-main',
        )}
        icon={isListening ? <MicOff size={16} /> : <Mic size={16} />}
      />
      {notice && (
        <Suspense fallback={null}>
          <MobileVoiceNoticeSheet notice={notice} onCancel={() => setNotice(null)} onRecord={onRecord} />
        </Suspense>
      )}
    </div>
  );
}
