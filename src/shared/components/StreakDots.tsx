import { useMemo } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../shared/utils/cn';
import { useLanguage } from '../../shared/i18n';

interface StreakDotsProps {
  sessionGroups: { date: Date; sessions: unknown[] }[];
  variant: 'modal' | 'mobile';
  /** Дни письма (`toDateString`) по всем подходам — `getActiveDayKeys`. */
  activeDays?: ReadonlySet<string> | undefined;
}

export function StreakDots({ sessionGroups, variant, activeDays }: StreakDotsProps) {
  const { language } = useLanguage();
  const reducedMotion = useReducedMotion();

  const days = useMemo(() => {
    // Н-1 (дейлик 05.12): день письма — любой подход заметки, а не только день
    // группы журнала (= последний подход), иначе кружки расходятся с серией.
    const active = new Set(activeDays);
    for (const g of sessionGroups) active.add(new Date(g.date).toDateString());
    const result = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const hasSession = active.has(d.toDateString());
      const isToday = i === 0;
      result.push({ date: d, hasSession, isToday });
    }
    return result;
  }, [sessionGroups, activeDays]);

  if (variant === 'mobile') {
    return (
      <div role="group" aria-label="Writing streak calendar" className="flex justify-between gap-1.5">
        {days.map((day, i) => (
          <div key={i} className="flex flex-col items-center gap-1 flex-1">
            <div
              role="gridcell"
              aria-label={day.hasSession ? `${day.date.toLocaleDateString()}: session written` : `${day.date.toLocaleDateString()}: no session`}
              className={cn(
                "w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold font-mono",
                day.hasSession
                  ? day.isToday
                    ? "bg-brand-primary text-surface-base"
                    : "bg-text-main/12 text-text-main/85"
                  : "bg-text-main/5 text-text-main/20",
                day.isToday && !day.hasSession ? "border border-text-main/15" : "border border-transparent"
              )}
            >
              {day.date.getDate()}
            </div>
            <span className="text-[9px] font-mono text-text-main/60 uppercase">
              {day.date.toLocaleDateString(language, { weekday: 'narrow' })}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="group" aria-label="Writing streak calendar" className="flex justify-between gap-1.5">
      {days.map((day, i) => (
        <motion.div
          key={i}
          initial={reducedMotion ? false : { scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.4, delay: i * 0.05, ease: [0.25, 1, 0.5, 1] }}
          className="flex flex-col items-center gap-1 flex-1"
        >
          <div
            role="gridcell"
            aria-label={day.hasSession ? `${day.date.toLocaleDateString()}: session written` : `${day.date.toLocaleDateString()}: no session`}
            className={cn(
              "w-8 h-8 rounded-full flex items-center justify-center text-label-sm font-bold transition-colors",
              day.hasSession
                ? day.isToday
                  ? "bg-brand-primary text-surface-base ring-2 ring-brand-primary/30 ring-offset-2 ring-offset-surface-card"
                  : "bg-brand-primary/40 text-text-main"
                : day.isToday
                  ? "bg-text-main/10 text-text-main/60 ring-2 ring-brand-primary/20 ring-offset-2 ring-offset-surface-card"
                  : "bg-text-main/10 text-text-main/60"
            )}
          >
            {day.date.getDate()}
          </div>
          <span className="text-[9px] font-mono text-text-main/60 uppercase">
            {day.date.toLocaleDateString(language, { weekday: 'narrow' })}
          </span>
        </motion.div>
      ))}
    </div>
  );
}
