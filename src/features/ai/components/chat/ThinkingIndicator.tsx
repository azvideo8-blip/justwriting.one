import { useEffect, useState } from 'react';
import { useLanguage } from '../../../../shared/i18n';
import { useAIStageStore } from '../../store/useAIStageStore';

// UXFIX-2: Animated activity indicator with seconds counter.
// Says what is actually happening. Most of the wait is spent searching notes and
// reading their summaries — the model is not involved yet — so a flat "думает…"
// was both wrong and uninformative on exactly the searches that take longest.
export function ThinkingIndicator({ name }: { name: string }) {
  const { t } = useLanguage();
  const [seconds, setSeconds] = useState(0);
  const stage = useAIStageStore(s => s.stage);
  const activity = stage ? t(`ai_stage_${stage}`) : t('ai_stage_preparing');

  useEffect(() => {
    const start = Date.now();
    const interval = setInterval(() => {
      setSeconds(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    // UX-11: счётчик секунд меняется каждую секунду — под role="status" скринридер читал бы его
    // непрерывно. Итог ответа объявляет AIChatMessages один раз.
    <div className="flex items-center gap-2 text-text-main/60">
      <span className="flex gap-1" aria-hidden="true">
        <span className="w-1.5 h-1.5 rounded-full bg-text-main/40 animate-pulse" style={{ animationDelay: '0ms' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-text-main/40 animate-pulse" style={{ animationDelay: '150ms' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-text-main/40 animate-pulse" style={{ animationDelay: '300ms' }} />
      </span>
      <span className="text-sm">{t('ai_thinking_status', { name, activity, seconds: String(seconds) })}</span>
    </div>
  );
}
