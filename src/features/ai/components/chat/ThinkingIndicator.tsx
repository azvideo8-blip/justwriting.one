import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useLanguage } from '../../../../shared/i18n';
import { useAIStageStore, type AIStage } from '../../store/useAIStageStore';

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

// UXFIX-2: Animated activity indicator with seconds counter.
// Says what is actually happening. Most of the wait is spent searching notes and
// reading their summaries — the model is not involved yet — so a flat "думает…"
// was both wrong and uninformative on exactly the searches that take longest.
export function ThinkingIndicator({ name }: { name: string }) {
  const { t } = useLanguage();
  const [seconds, setSeconds] = useState(0);
  const stage = useAIStageStore(s => s.stage);
  const reduce = useReducedMotion();
  // MV-2: след — по штриху на каждый этап, который этот ход реально прошёл.
  // Путь зависит от запроса (memory и timeline бывают не всегда, search и rank
  // повторяются), поэтому считаем различные увиденные этапы, а не номер в типе.
  const [seen, setSeen] = useState<AIStage[]>([]);
  if (stage && !seen.includes(stage)) setSeen([...seen, stage]);
  const dashes = Math.max(seen.length, 1);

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
      <span className="flex gap-[3px]" aria-hidden="true" data-testid="ai-stage-trail">
        {Array.from({ length: dashes }, (_, i) => (
          <span
            key={i}
            className={`w-2.5 h-0.5 rounded-full bg-text-main ${i < dashes - 1 ? 'opacity-50' : reduce ? 'opacity-70' : 'stage-dash-now'}`}
          />
        ))}
      </span>
      {/* Порядок слов — за переводом: шаблон режется по подстановкам, строки в коде не склеиваются.
          Имя и секунды стоят на месте, перекатывается только занятие. */}
      <span className="text-sm">
        {t('ai_thinking_status').split(/(\{name\}|\{activity\}|\{seconds\})/).map((part, i) => {
          if (part === '{name}') return <span key={i}>{name}</span>;
          if (part === '{seconds}') return <span key={i} className="tabular-nums" data-testid="ai-thinking-seconds">{seconds}</span>;
          if (part !== '{activity}') return <span key={i}>{part}</span>;
          return (
            <span key={i} className="inline-grid overflow-hidden align-bottom">
              <AnimatePresence initial={false}>
                <motion.span
                  key={stage ?? 'preparing'}
                  className="[grid-area:1/1] whitespace-nowrap"
                  // transform строкой: так движок отдаёт анимацию композитору.
                  initial={{ opacity: 0, transform: reduce ? 'translateY(0px)' : 'translateY(8px)' }}
                  animate={{ opacity: 1, transform: 'translateY(0px)', transition: { duration: reduce ? 0.12 : 0.2, ease: EASE_OUT_STRONG } }}
                  exit={{ opacity: 0, transform: reduce ? 'translateY(0px)' : 'translateY(-8px)', transition: { duration: reduce ? 0.12 : 0.14, ease: EASE_OUT_STRONG } }}
                >
                  {stage ? t(`ai_stage_${stage}`) : t('ai_stage_preparing')}
                </motion.span>
              </AnimatePresence>
            </span>
          );
        })}
      </span>
    </div>
  );
}
