import { usePulledMark } from '../hooks/usePulledMarks';

// MV-6b: свет пришедшей с другого устройства строки. Слой стоит первым ребёнком
// строки: через `.pulled-glow ~ *` CSS заодно подсвечивает значок облака, а сама
// строка из-за пометки не перерисовывается — подписан только этот слой.
export function PulledGlow({ id }: { id: string }) {
  return usePulledMark(id) === 'glow'
    ? <span aria-hidden="true" data-testid="pulled-glow" className="pulled-glow pointer-events-none absolute inset-0 rounded-[inherit]" />
    : null;
}

/** «Уменьшить движение»: вместо света — слово рядом с названием. */
export function PulledWord({ id, t }: { id: string; t: (key: string) => string }) {
  return usePulledMark(id) === 'word'
    ? <span data-testid="pulled-word" className="shrink-0 text-[12px] font-normal not-italic text-brand-soft">{t('archive_row_updated')}</span>
    : null;
}
