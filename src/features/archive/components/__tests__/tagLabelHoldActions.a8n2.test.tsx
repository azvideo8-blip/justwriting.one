// Аудит 03.12 обл. 8 Н-2: на телефоне теги и метки нельзя было переименовать и удалить —
// кнопки правки только по наведению (hidden md:flex). Теперь удержание фишки в листе
// открывает действия, «+ Новая метка» есть всегда.
// Мутации: снять hold.handlers с фишки — красный «удержание открывает действия»;
// снять swallowClick — красный «отпускание не переключает фильтр».
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { ArchiveTagBar } from '../ArchiveTagBar';
import { ArchiveLabelBar } from '../ArchiveLabelBar';
import { HOLD_PRESS_MS } from '../../../../shared/hooks/useHoldPress';

vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ t: (k: string) => k, language: 'ru' }) }));

const t = (k: string) => k;
afterEach(() => { cleanup(); vi.useRealTimers(); });

function tagBar(over: Partial<Parameters<typeof ArchiveTagBar>[0]> = {}) {
  const props = {
    allTags: ['работа'], selectedTags: [], tagCounts: { работа: 2 }, onToggleTag: vi.fn(),
    renamingTag: null, renameTagValue: '', setRenameTagValue: vi.fn(),
    onStartRename: vi.fn(), onRenameSubmit: vi.fn(), onRenameCancel: vi.fn(), onDeleteTag: vi.fn(),
    onResetTags: vi.fn(), showControls: false, t, variant: 'sheet' as const, ...over,
  };
  render(<ArchiveTagBar {...props} />);
  return props;
}

describe('Н-2 обл. 8: теги и метки на телефоне', () => {
  it('удержание тега открывает действия, «переименовать» зовёт редактор', () => {
    vi.useFakeTimers();
    const p = tagBar();
    const chip = screen.getByText('#работа').closest('button')!;
    fireEvent.pointerDown(chip);
    act(() => { vi.advanceTimersByTime(HOLD_PRESS_MS + 10); });
    fireEvent.pointerUp(chip);
    fireEvent.click(chip);
    expect(p.onToggleTag, 'отпускание после удержания переключило фильтр').not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'archive_tag_rename' }));
    expect(p.onStartRename).toHaveBeenCalledWith('работа');
  });

  it('КОНТРОЛЬ: короткое касание — фильтр, без листа', () => {
    const p = tagBar();
    fireEvent.click(screen.getByText('#работа').closest('button')!);
    expect(p.onToggleTag).toHaveBeenCalledWith('работа');
    expect(screen.queryByRole('button', { name: 'archive_tag_rename' })).toBeNull();
  });

  it('метки: без единой метки в листе есть «+ Новая метка»', () => {
    const setAddingLabel = vi.fn();
    render(<ArchiveLabelBar
      labels={[]} selectedLabels={[]} onToggleLabel={vi.fn()} labelCounts={{}}
      addingLabel={false} setAddingLabel={setAddingLabel}
      newLabelName="" setNewLabelName={vi.fn()} newLabelColor="#fff" setNewLabelColor={vi.fn()} onAddLabel={vi.fn()}
      editingLabelId={null} setEditingLabelId={vi.fn()} editLabelName="" setEditLabelName={vi.fn()}
      editLabelColor="#fff" setEditLabelColor={vi.fn()} onUpdateLabel={vi.fn()} onDeleteLabel={vi.fn()}
      showControls={false} t={t} variant="sheet"
    />);
    fireEvent.click(screen.getByText(/archive_add_label/));
    expect(setAddingLabel).toHaveBeenCalledWith(true);
  });
});
