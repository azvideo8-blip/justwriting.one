import React, { useEffect, useState, useRef } from 'react';
import { X } from 'lucide-react';
import { useLanguage } from '../../../shared/i18n';
import { cn } from '../../../core/utils/utils';
import { Button } from '../../../shared/components/Button';
import { IconButton } from '../../../shared/components/IconButton';

interface InlineTagsProps {
  tags: string[];
  onChange: (tags: string[]) => void;
  allTags?: string[] | undefined;
  /** «row» — строка архива и карточка: без тегов — приглушённая плашка
   *  «+ тег», с тегами — «+» после них; видны всегда (владелец, 2026-09-30,
   *  отменил скрытие до hover из DC-A4). Поле ввода можно открыть и снаружи —
   *  пунктом меню «Добавить тег». «sheet» — лист «Инфо» на телефоне (SA-19):
   *  Inter 13, «×» и «+ тег» — настоящие цели 44 px рядом друг с другом, без
   *  расширения через ::after, чья зона перекрывала соседа и могла удалить тег
   *  вместо добавления. */
  variant?: 'row' | 'panel' | 'sheet';
  isAdding?: boolean | undefined;
  onStartAdding?: (() => void) | undefined;
  onStopAdding?: (() => void) | undefined;
}

export function InlineTags({
  tags,
  onChange,
  allTags,
  variant = 'panel',
  isAdding,
  onStartAdding,
  onStopAdding,
}: InlineTagsProps) {
  const [ownAdding, setOwnAdding] = useState(false);
  const adding = isAdding ?? ownAdding;
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { t } = useLanguage();

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(-1);

  const openInput = () => {
    if (onStartAdding) onStartAdding();
    else setOwnAdding(true);
  };

  const closeInput = () => {
    setOwnAdding(false);
    onStopAdding?.();
  };

  // Поле открывает меню строки; оно возвращает фокус своей кнопке уже после
  // монтирования ввода, поэтому фокус ставится ещё раз на следующем кадре.
  useEffect(() => {
    if (!adding) return;
    inputRef.current?.focus();
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [adding]);

  const removeTag = (e: React.MouseEvent, tag: string) => {
    e.stopPropagation();
    onChange(tags.filter(t => t !== tag));
  };

  const selectSuggestion = (tag: string) => {
    onChange([...tags, tag]);
    setInput('');
    setSuggestions([]);
    setSelectedIdx(-1);
    inputRef.current?.focus();
  };

  const addTag = () => {
    const val = input.trim().replace(/^#+/, '');
    if (val && !tags.some(t => t.toLowerCase() === val.toLowerCase())) {
      onChange([...tags, val]);
    }
    setInput('');
    setSuggestions([]);
    setSelectedIdx(-1);
    closeInput();
  };

  const sheet = variant === 'sheet';

  return (
    <div className={cn('flex flex-wrap items-center', sheet ? 'gap-x-2 gap-y-1' : 'gap-1.5')} onClick={e => e.stopPropagation()}>
      {tags.map(tag => sheet ? (
        <span
          key={tag}
          className="flex items-center rounded-full bg-text-main/[0.05] pl-3 text-[13px] text-text-main"
        >
          #{tag}
          <IconButton
            onClick={e => removeTag(e, tag)}
            className="h-11 w-11 rounded-full text-text-main/60"
            label={t('archive_tag_remove')}
            icon={<X size={14} aria-hidden="true" />}
          />
        </span>
      ) : (
        <span
          key={tag}
          className="group/tag flex items-center gap-1 font-mono text-label text-text-main/60 border border-border-subtle rounded px-1.5 py-0.5 hover:border-text-main/20 transition-colors"
        >
          #{tag}
          <IconButton
            onClick={e => removeTag(e, tag)}
            className="w-auto h-auto rounded text-text-main/60 hover:text-accent-danger transition-colors opacity-100 md:opacity-0 md:group-hover/tag:opacity-100 -mr-0.5 p-1.5 md:p-0.5 flex items-center justify-center touch-manipulation"
            label={t('archive_tag_remove')}
            icon={<X className="w-2.5 h-2.5 md:w-2 md:h-2" />}
          />
        </span>
      ))}

      {adding ? (
        <div className="relative">
          <input
            ref={inputRef}
            value={input}
            aria-label={t('archive_add_tag_aria')}
            onChange={e => {
              setInput(e.target.value);
              setSelectedIdx(-1);
              if (allTags && e.target.value.trim()) {
                const q = e.target.value.trim().toLowerCase();
                setSuggestions(
                  allTags.filter(t => t.toLowerCase().includes(q) && !tags.includes(t)).slice(0, 7)
                );
              } else {
                setSuggestions([]);
              }
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx(i => Math.min(i + 1, suggestions.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx(i => Math.max(i - 1, -1));
              }
              if (e.key === 'Enter') {
                if (selectedIdx >= 0 && suggestions[selectedIdx]) {
                  selectSuggestion(suggestions[selectedIdx]);
                } else {
                  addTag();
                }
              }
              if (e.key === 'Escape') { closeInput(); setInput(''); setSuggestions([]); }
            }}
            onBlur={() => { blurTimerRef.current = setTimeout(() => { setSuggestions([]); setSelectedIdx(-1); addTag(); }, 0); }}
            placeholder={t('archive_tag_placeholder_short')}
            // Владелец 28.11: поле мельче 16 px iPhone приближает при фокусе — в листе «Инфо» 16 px.
            className={sheet
              ? 'min-h-11 w-32 rounded-full border border-text-main/20 bg-transparent px-3 font-mono text-[16px] text-text-main outline-none'
              : 'font-mono text-label text-text-main border border-text-main/20 rounded px-1.5 py-0.5 bg-transparent outline-none w-16'}
          />
          {suggestions.length > 0 && (
            <div className="absolute top-full left-0 mt-0.5 z-[var(--z-panel)] bg-surface-popup border border-border-subtle rounded-lg shadow-lg py-1 min-w-[120px]">
              {suggestions.map((s, i) => (
                <Button
                  key={s}
                   onMouseDown={e => { e.preventDefault(); if (blurTimerRef.current) clearTimeout(blurTimerRef.current); selectSuggestion(s); }}
                  className={cn(
                    "w-full text-left px-2.5 py-1 font-mono text-label-sm text-text-main/70 hover:bg-text-main/5 transition-colors",
                    i === selectedIdx && "bg-text-main/8 text-text-main"
                  )}
                >
                  #{s}
                </Button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <Button
          onClick={e => { e.stopPropagation(); openInput(); }}
          aria-label={t('archive_add_tag_aria')}
          className={sheet ? 'min-h-11 rounded-full px-3 text-[13px] font-medium text-text-main/60' : cn(
            // G-6 (R3-035): сама кнопка 20×20, цель нажатия — 44px. Там, где
            // hover нет (тач), «+» виден сразу: иначе он невидим, но объявляется.
            // p-0: без него отступы Button растягивали кнопку до 32×20.
            "clickable-target-expansion w-5 h-5 p-0 flex items-center justify-center rounded text-[13px] leading-none text-text-main/50 hover:text-brand-soft transition-[opacity,color]",
            // «+ тег» виден всегда, без наведения — владелец не находил его
            // (DC-A4 прятал плашку до hover). Приглушён, пунктирной рамкой.
            variant === 'row'
              ? cn("border border-dashed border-text-main/20 hover:border-brand-soft/40", tags.length === 0 && "w-auto px-1.5 font-mono text-label")
              : "border border-border-subtle hover:border-brand-soft/40",
          )}
        >
          {sheet || (variant === 'row' && tags.length === 0) ? t('archive_tag_add_short') : '+'}
        </Button>
      )}
    </div>
  );
}
