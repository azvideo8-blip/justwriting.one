import { ModalShell, SheetTitle } from '../../../shared/components/ModalShell';
import { Button } from '../../../shared/components/Button';

export interface ChipAction { key: string; label: string; destructive?: boolean; onSelect: () => void }

/** Аудит 03.12 обл. 8 Н-2: действия с тегом или меткой на телефоне — лист по удержанию фишки. */
export function ChipActionsSheet({ title, actions, onClose }: { title: string; actions: ChipAction[]; onClose: () => void }) {
  const titleId = 'chip-actions-title';
  return (
    <ModalShell open onClose={onClose} labelId={titleId} variant="sheet">
      <div className="p-4 space-y-2 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]">
        <SheetTitle id={titleId}>{title}</SheetTitle>
        {actions.map(a => (
          <Button
            key={a.key}
            onClick={() => { onClose(); a.onSelect(); }}
            className={a.destructive
              ? 'min-h-11 w-full justify-start rounded-xl px-3 text-[15px] text-accent-danger'
              : 'min-h-11 w-full justify-start rounded-xl border border-border-subtle px-3 text-[15px] text-text-main'}
            {...(a.destructive ? { variant: 'danger' as const } : {})}
          >
            {a.label}
          </Button>
        ))}
      </div>
    </ModalShell>
  );
}
