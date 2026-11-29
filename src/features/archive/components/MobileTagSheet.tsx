import { useMemo, useState } from 'react';
import { ModalShell, SheetTitle } from '../../../shared/components/ModalShell';
import { Button } from '../../../shared/components/Button';
import { Input } from '../../../shared/components/Input';
import { useLanguage } from '../../../shared/i18n';
import { useExitLinger } from '../../../shared/hooks/useExitLinger';

/**
 * Владелец 28.11: «Добавить тег» на телефоне открывал крошечное поле прямо в строке
 * архива (шрифт < 16 px) — iPhone приближал весь экран. Лист снизу, как у
 * переименования (MF-11): поле 16 px, свои теги — подсказками-кнопками.
 */
export function MobileTagSheet({ open = true, ...rest }: TagSheetProps) {
  return useExitLinger(open) ? <TagSheetBody open={open} {...rest} /> : null;
}

interface TagSheetProps {
  open?: boolean;
  tags: string[];
  allTags?: string[] | undefined;
  onCancel: () => void;
  /** Новый список тегов заметки. */
  onSave: (tags: string[]) => void;
}

/** Тот же разбор, что у InlineTags: «#» в начале снимается, регистр не дублирует. */
export function withTag(tags: string[], raw: string): string[] | null {
  const val = raw.trim().replace(/^#+/, '');
  if (!val || tags.some(t => t.toLowerCase() === val.toLowerCase())) return null;
  return [...tags, val];
}

function TagSheetBody({ open = true, tags, allTags, onCancel, onSave }: TagSheetProps) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState('');
  const suggestions = useMemo(() => {
    const q = draft.trim().replace(/^#+/, '').toLowerCase();
    const own = new Set(tags.map(x => x.toLowerCase()));
    return (allTags ?? [])
      .filter(x => !own.has(x.toLowerCase()) && (!q || x.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [draft, tags, allTags]);
  const add = (raw: string) => {
    const next = withTag(tags, raw);
    if (next) onSave(next);
    else onCancel();
  };
  return (
    <ModalShell open={open} onClose={onCancel} labelId="note-tag-title" variant="sheet">
      <div className="p-5 pb-[calc(env(safe-area-inset-bottom,0px)+20px)]">
        <SheetTitle id="note-tag-title">{t('archive_add_tag_aria')}</SheetTitle>
        <Input
          autoFocus
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') add(draft); }}
          aria-label={t('archive_add_tag_aria')}
          placeholder={t('archive_tag_placeholder_short')}
          enterKeyHint="done"
          autoCapitalize="none"
          className="mt-4 min-h-12 bg-transparent text-[16px]"
          data-testid="tag-sheet-input"
        />
        {suggestions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" data-testid="tag-sheet-suggestions">
            {suggestions.map(s => (
              <Button key={s} onClick={() => add(s)} className="min-h-11 rounded-full bg-text-main/[0.05] px-3 font-mono text-[14px] text-text-main/80">
                #{s}
              </Button>
            ))}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onCancel} className="min-h-11 px-4 text-[15px] text-text-main/60">{t('common_cancel')}</Button>
          <Button variant="primary" onClick={() => add(draft)} disabled={!draft.trim().replace(/^#+/, '')} className="min-h-11 rounded-xl px-4 text-[15px] font-medium">{t('common_save')}</Button>
        </div>
      </div>
    </ModalShell>
  );
}
