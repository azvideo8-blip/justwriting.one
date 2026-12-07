import { useState } from 'react';
import type { ArchiveSession } from '../types';
import type { Label } from '../../../types';
import { useNoteStorageActions, type StorageDoc } from './useNoteStorageActions';
import { buildNoteActions, sectionsToMenuEntries, type NoteAIState } from './noteActions';
import { Download } from 'lucide-react';
import { Menu, type MenuAnchor, type MenuEntry } from '../../../shared/components/Menu';
import { useNoteExport } from '../hooks/useNoteExport';
import { useDiscussNote } from '../hooks/useDiscussNote';

/** Строка и карточка заметки показывают одно и то же: цветные иконки копий и
 *  разбора плюс меню «⋯» (и контекстное). Всё это собирается здесь, чтобы два
 *  вида не разошлись по составу и обработчикам. */
export function useNoteMenu({
  session,
  userId,
  t,
  labels,
  onOpen,
  onRename,
  onAddTag,
  onDelete,
  onLabelChange,
  onStorageChange,
  aiProcessed,
  aiLoading,
  onAIClick,
  aiExclusionLoading,
  onAIExclusionClick,
}: {
  session: ArchiveSession;
  userId: string;
  t: (key: string) => string;
  labels?: Label[] | undefined;
  onOpen: () => void;
  onRename: () => void;
  onAddTag?: (() => void) | undefined;
  onDelete?: ((session: ArchiveSession) => void) | undefined;
  onLabelChange?: ((session: ArchiveSession, labelId: string | undefined) => void) | undefined;
  onStorageChange?: (() => void) | undefined;
  aiProcessed?: boolean | undefined;
  aiLoading?: boolean | undefined;
  onAIClick?: (() => void) | undefined;
  aiExclusionLoading?: boolean | undefined;
  onAIExclusionClick?: (() => void) | undefined;
}) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  // «Сохранить как…» открывает второе меню с форматами на том же месте — как лист
  // на телефоне подменяет пункты форматами.
  const [saveAsAnchor, setSaveAsAnchor] = useState<MenuAnchor | null>(null);
  const formats = useNoteExport(session, userId);
  const discuss = useDiscussNote(session);

  const doc: StorageDoc = {
    localId: session._isLocal ? session.id : undefined,
    cloudId: session._linkedCloudId,
    hasLocal: !!session._isLocal,
    hasCloud: !!session._hasCloudCopy,
    hasPendingSync: !!session._hasPendingSync,
    isTooLargeForSync: !!session._isTooLargeForSync,
    localOnly: !!session._localOnly,
  };
  const exclusion = onAIExclusionClick
    ? { excluded: !!session.excludedFromAI, loading: !!aiExclusionLoading, onClick: onAIExclusionClick }
    : undefined;
  const ai: NoteAIState | undefined = onAIClick
    ? { processed: !!aiProcessed, loading: !!aiLoading, onClick: onAIClick }
    : undefined;

  const storage = useNoteStorageActions({
    doc,
    userId,
    onStorageChange: () => onStorageChange?.(),
    ...(exclusion ? { exclusion } : {}),
  });

  const actionEntries = sectionsToMenuEntries(buildNoteActions({
    t,
    doc,
    userId,
    storage,
    labels,
    currentLabelId: session.labelId,
    ...(onLabelChange ? { onLabelChange: (labelId: string | undefined) => onLabelChange(session, labelId) } : {}),
    onOpen,
    onRename,
    ...(onAddTag ? { onAddTag } : {}),
    ...(ai ? { ai } : {}),
    ...(discuss ? { onDiscuss: discuss } : {}),
    ...(exclusion ? { exclusion } : {}),
    onDelete: () => onDelete?.(session),
  }));

  // Перед «Удалить заметку» (и её разделителем) — как на телефоне.
  const saveAs: MenuEntry = { kind: 'item', key: 'saveAs', label: t('archive_save_as'), icon: <Download size={15} aria-hidden="true" />, onSelect: () => setSaveAsAnchor(anchor) };
  const del = actionEntries.findIndex(e => e.key === 'delete');
  const at = del < 0 ? actionEntries.length : actionEntries[del - 1]?.kind === 'separator' ? del - 1 : del;
  const entries = [...actionEntries.slice(0, at), saveAs, ...actionEntries.slice(at)];

  const saveAsMenu = saveAsAnchor !== null && (
    <Menu
      entries={formats.map(f => ({ kind: 'item', key: f.key, label: f.label, icon: <Download size={15} aria-hidden="true" />, onSelect: () => { void f.run(); } }))}
      anchor={saveAsAnchor}
      onClose={() => setSaveAsAnchor(null)}
      label={t('archive_save_as')}
    />
  );

  return { doc, storage, ai, exclusion, entries, anchor, setAnchor, saveAsMenu };
}
