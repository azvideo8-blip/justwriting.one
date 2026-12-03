import { useEffect, useState } from 'react';
import { loadAnalysisCoverage, type AnalysisCoverage } from '../../utils/analysisCoverage';
import { useLanguage } from '../../../../shared/i18n';
import { cn } from '../../../../core/utils/utils';

/**
 * UX-6: тихая строка «Собеседник видит N из M заметок» + ссылка на неразобранные.
 * Нет данных (сбой чтения, пока читается, заметок нет) — строки нет вовсе. Все разобраны —
 * строка без ссылки. Модели ничего не уходит: счёт локальный.
 */
export function AICoverageLine({ refreshKey, onOpenUnanalysed, className }: {
  /** Меняется, когда мог поменяться набор разобранных (новый ход, другой разговор). */
  refreshKey: string | number;
  onOpenUnanalysed?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const { t, tp } = useLanguage();
  const [coverage, setCoverage] = useState<AnalysisCoverage | null>(null);
  useEffect(() => {
    let alive = true;
    void loadAnalysisCoverage().then(c => { if (alive) setCoverage(c); });
    return () => { alive = false; };
  }, [refreshKey]);

  if (!coverage || coverage.total === 0) return null;
  const text = tp('ai_coverage_line', coverage.total).replace('{n}', String(coverage.analysed));
  const missing = coverage.analysed < coverage.total;
  return (
    <p className={cn('text-xs text-text-main/60', className)} data-testid="ai-coverage-line">
      {text}
      {missing && onOpenUnanalysed && (
        <>
          {' · '}
          <button type="button" onClick={onOpenUnanalysed} className="inline-flex min-h-11 md:min-h-0 items-center underline hover:text-text-main/80" data-testid="ai-coverage-unanalysed">
            {t('ai_coverage_show_unanalysed')}
          </button>
        </>
      )}
    </p>
  );
}
