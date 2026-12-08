import React, { useState, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { format } from 'date-fns';
import { Trash2 } from 'lucide-react';
import type { AppUser } from '../../core/auth/types';
import { UserProfile } from '../../types';
import { cn } from '../../core/utils/utils';
import { useLocalStorage } from '../../shared/hooks/useLocalStorage';
import { z } from 'zod';
import { AdaptiveContainer } from '../../shared/components/Layout/AdaptiveContainer';
import { useLanguage } from '../../shared/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { EmptyState } from '../../shared/components/EmptyState';
import { LoadStateView, LoadNotice } from '../../shared/components/LoadStateView';
import { mapLoadState } from '../../shared/loadState';
import { useConfirmDialog } from '../../shared/components/ConfirmDialog';
import { useUserId } from '../../shared/hooks/useUserId';
import { ArchiveHeader, type SortMode } from '../../features/archive/components/ArchiveHeader';
import { MobileArchiveHeader } from '../../features/archive/components/MobileArchiveHeader';
import { MobileInlinePanel } from '../../features/archive/components/MobileInlinePanel';
import { MobileArchiveMenuSheet } from '../../features/archive/components/MobileArchiveMenuSheet';
import { useToast } from '../../shared/components/Toast';
import { ArchiveTagBar } from '../../features/archive/components/ArchiveTagBar';
import { ArchiveLabelBar } from '../../features/archive/components/ArchiveLabelBar';
import { isSearchShortcut } from '../../features/archive/utils/searchShortcut';
import { ArchiveNoteList } from '../../features/archive/components/ArchiveNoteList';
import { ImportDropOverlay } from '../../features/archive/components/ImportDropOverlay';
import { OnThisDayCard } from '../../core/components/OnThisDayCard';
import { ArchiveSidebarContent, MobileArchiveSidebarSheet } from '../../features/archive/components/MobileArchiveSidebarSheet';
import { useArchiveData } from '../../features/archive/hooks/useArchiveData';
import type { ArchiveSession } from '../../features/archive/types';
import { useProfileLabels } from '../../features/profile/hooks/useProfileLabels';
import { useTagEditor } from '../../features/archive/hooks/useTagEditor';
import { useLabelEditor } from '../../features/archive/hooks/useLabelEditor';
import { useArchiveGrouping } from '../../features/archive/hooks/useArchiveGrouping';
import { useLayoutMode } from '../../shared/hooks/useLayoutMode';
import { closePanelsForNavigation } from '../../shared/hooks/usePanelHistory';
import { rebuildWordCloud } from '../../features/archive/hooks/useArchiveWordCloud';

import { ArchiveTrashView } from '../../features/archive/components/ArchiveTrashView';

import { NoteAnalysisService } from '../../features/ai/services/NoteAnalysisService';
import { onlyUnanalysed } from '../../features/archive/utils/unanalysedFilter';
import { AISummaryService } from '../../features/ai/services/AISummaryService';
import { findRelatedNotes } from '../../features/ai/utils/relatedNotes';
import { mayMorph, morph, noteMorphEnabled, rowTitleEl } from '../../features/archive/utils/noteMorph';

type PreviewModule = { default: typeof import('../../features/archive/components/DocumentPreview').DocumentPreview };
let loadedPreview: PreviewModule | null = null;
const loadPreview = () =>
  import('../../features/archive/components/DocumentPreview').then(m => (loadedPreview = { default: m.DocumentPreview }));
// MV-8: уже загруженный кусок отдаём синхронным thenable — lazy разрешается в том же
// рендере, без Suspense, и переход (`flushSync` внутри startViewTransition) видит
// читалку в том же коммите. Не загружен — обычный import().
const DocumentPreview = lazy(() =>
  loadedPreview ? ({ then: (ok: (m: PreviewModule) => void) => ok(loadedPreview!) } as unknown as Promise<PreviewModule>) : loadPreview()
);
const ArchiveSidebar = lazy(() =>
  import('../../features/archive/components/ArchiveSidebar').then(m => ({ default: m.ArchiveSidebar }))
);

interface ArchiveViewProps {
  user: AppUser | null;
  profile: UserProfile | null;
}

export function ArchivePage({ user, profile }: ArchiveViewProps) {
  const { t, tp, language } = useLanguage();
  const { confirm } = useConfirmDialog();
  const navigate = useNavigate();
  const userId = useUserId(user);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  // MF-17: на телефоне календарь и статистика — панель над заметками, а не лист.
  const [calendarOpen, setCalendarOpen] = useState(false);
  // MR-8: на телефоне остальные контролы шапки живут в этом листе.
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const [showTagLabelBars, setShowTagLabelBars] = useState(false);
  const { layoutMode } = useLayoutMode();
  const isMobile = layoutMode === 'mobile';

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isSearchShortcut(e, document.activeElement)) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  const { labels: profileLabels, addLabel, updateLabel, removeLabel } = useProfileLabels(userId, profile?.labels ?? []);

  const [activeTab, setActiveTab] = useState<'notes' | 'trash'>('notes');

  // UX-6: `/archive?filter=unanalysed` — ссылка из чата «Показать неразобранные». Нет ответа от
  // базы (analysedMap null) — фильтр не применяем и говорим об этом: «не прочиталось» не равно «все разобраны».
  const [archiveParams, setArchiveParams] = useSearchParams();
  const unanalysedOnly = archiveParams.get('filter') === 'unanalysed';
  const [analysedMap, setAnalysedMap] = useState<Record<string, boolean> | null>(null);
  // Ревью UX-6: «ещё читается» и «не прочиталось» — разные состояния; до ответа не пугаем отказом.
  const [analysedFailed, setAnalysedFailed] = useState(false);

  const {
    listState, fetchSessions, sessions, trashedSessions, daysUnknown, streakOf,
    handleTrashSession, handleRestoreSession, handlePermanentDeleteSession, handleEmptyTrash,
    handleTagsChange, handleTitleChange, handleDateChange, handleLabelChange,
    previewSession, setPreviewSession, openPreview,
    allTags, tagCounts, labelCounts, filteredByFilters, filteredSessions, searchQuery, setSearchQuery,
    selectedDate, setSelectedDate, selectedMonth: _selectedMonth, setSelectedMonth,
    selectedTags, setSelectedTags, selectedLabels, toggleLabel,
    statsTitle, hasActiveFilter, resetStatsFilter,
    sessionsByDate, wordsByDate, wordCloud, maxCount,
    dateLocale,
  } = useArchiveData(user, userId, t, language, profileLabels);

  // MV-8 (флаг владельца `note_morph`, только телефон): заголовок строки переезжает
  // в читалку. Нельзя переезжать (нет API, «уменьшить движение», кусок не готов,
  // строки нет на экране) — кроссфейд. Флаг выключен — въезд снизу, как раньше.
  const [morphOn, setMorphOn] = useState(false);
  const [morphedId, setMorphedId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void noteMorphEnabled(user?.uid).then(v => { if (live) setMorphOn(v); });
    return () => { live = false; };
  }, [user?.uid]);
  const morphing = morphOn && isMobile;
  useEffect(() => {
    // Кусок читалки — заранее, чтобы первое открытие тоже переезжало.
    if (morphing) void loadPreview().catch(() => { /* откроется обычным путём */ });
  }, [morphing]);
  const openNote = (s: ArchiveSession, fromList: boolean) => {
    if (morphing && fromList && mayMorph(rowTitleEl(s.id), loadedPreview !== null)) {
      morph(s.id, true, () => { setMorphedId(s.id); void openPreview(s); });
      return;
    }
    setMorphedId(null);
    void openPreview(s);
  };
  const backFromReader = morphing && previewSession ? () => {
    const id = previewSession.id;
    const close = () => setPreviewSession(null);
    if (mayMorph(rowTitleEl(id), true)) morph(id, false, close); else close();
  } : undefined;

  useEffect(() => {
    if (!unanalysedOnly) return;
    let alive = true;
    AISummaryService.hasAll().then(
      m => { if (alive) { setAnalysedMap(m); setAnalysedFailed(false); } },
      () => { if (alive) { setAnalysedMap(null); setAnalysedFailed(true); } },
    );
    return () => { alive = false; };
  }, [unanalysedOnly, sessions]);
  const viewSessions = useMemo(
    () => (unanalysedOnly ? onlyUnanalysed(filteredSessions, analysedMap) : filteredSessions),
    [unanalysedOnly, analysedMap, filteredSessions],
  );

  const filteredTrashedSessions = useMemo(() => {
    if (!searchQuery.trim()) return trashedSessions;
    const q = searchQuery.toLowerCase();
    return trashedSessions.filter(s =>
      (s.title && s.title.toLowerCase().includes(q)) ||
      (s.content && s.content.toLowerCase().includes(q)) ||
      (s.tags && s.tags.some(tag => tag.toLowerCase().includes(q)))
    );
  }, [trashedSessions, searchQuery]);

  const requestTrash = async (session: ArchiveSession) => {
    const ok = await confirm({
      title: t('archive_delete_confirm'),
      message: `${session.title ? `«${session.title}»

` : ''}${t('session_delete_confirm_desc')}`,
      confirmLabel: t('storage_delete_confirm'),
      cancelLabel: t('common_cancel'),
    });
    if (ok) await handleTrashSession(session);
  };

  const requestPermanentDelete = async (session: ArchiveSession) => {
    const ok = await confirm({
      title: t('archive_trash_delete_forever'),
      message: `${session.title ? `«${session.title}»

` : ''}${t('archive_trash_delete_forever_confirm')}`,
      confirmLabel: t('storage_delete_confirm'),
      cancelLabel: t('common_cancel'),
    });
    if (ok) await handlePermanentDeleteSession(session);
  };

  const requestEmptyTrash = async () => {
    const ok = await confirm({
      title: t('archive_trash_clear'),
      message: t('archive_trash_clear_confirm'),
      confirmLabel: t('storage_delete_confirm'),
      cancelLabel: t('common_cancel'),
    });
    if (ok) await handleEmptyTrash(trashedSessions);
  };

  const previewContext = useMemo(() => {
    const totalActive = selectedLabels.length + selectedTags.length + (selectedDate ? 1 : 0);
    if (totalActive !== 1) return undefined;
    if (selectedLabels.length === 1) {
      return profileLabels.find(l => l.id === selectedLabels[0])?.name;
    }
    if (selectedTags.length === 1) {
      return '#' + selectedTags[0];
    }
    if (selectedDate) {
      return format(selectedDate, 'd MMM yyyy', { locale: dateLocale });
    }
    return undefined;
  }, [selectedLabels, selectedTags, selectedDate, profileLabels, dateLocale]);

  const tagEditor = useTagEditor(userId, fetchSessions);
  const labelEditor = useLabelEditor({ addLabel, updateLabel, removeLabel, labels: profileLabels });

  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  const handleImportFiles = async (files: FileList) => {
    const { importFilesWithFeedback } = await import('../../features/archive/services/archiveImport');
    await importFilesWithFeedback(files, {
      userId,
      isSignedIn: !!user,
      showToast,
      t,
      onImported: () => {
        void fetchSessions();
        void rebuildWordCloud(userId).catch(() => {});
      },
    });
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer !== null && e.dataTransfer.files.length > 0) {
      void handleImportFiles(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files !== null && e.target.files.length > 0) {
      void handleImportFiles(e.target.files);
    }
  };

  // WD-1: неполный ответ (облако или подходы) — серии нет, а не неполное число.
  const filteredStreakDays = useMemo(() => streakOf(filteredByFilters), [streakOf, filteredByFilters]);

  const [viewMode, setViewMode] = useLocalStorage<'list' | 'grid'>(
    'archive_viewMode',
    'list',
    z.enum(['list', 'grid'])
  );

  // Владелец 27.10: на телефоне поле поиска скрыто по умолчанию, включается
  // переключателем «Поиск» в листе «⋯».
  const [mobileSearchVisible, setMobileSearchVisible] = useLocalStorage<boolean>(
    'archive_mobileSearchVisible',
    false,
    z.boolean()
  );

  const [sortMode, setSortMode] = useLocalStorage<SortMode>(
    'archive_sortMode',
    'newest',
    z.enum(['newest', 'oldest', 'longest', 'shortest', 'title_az', 'title_za'])
  );

  const sortLabels: Record<SortMode, string> = useMemo(() => ({
    newest: t('archive_sort_newest'),
    oldest: t('archive_sort_oldest'),
    longest: t('archive_sort_longest'),
    shortest: t('archive_sort_shortest'),
    title_az: t('archive_sort_title_az'),
    title_za: t('archive_sort_title_za'),
  }), [t]);

  const sortedSessions = useMemo(() => {
    const s = [...viewSessions];
    switch (sortMode) {
      case 'oldest':    return s.sort((a, b) => (a.sessionStartTime ?? 0) - (b.sessionStartTime ?? 0));
      case 'newest':    return s.sort((a, b) => (b.sessionStartTime ?? 0) - (a.sessionStartTime ?? 0));
      case 'longest':   return s.sort((a, b) => b.wordCount - a.wordCount);
      case 'shortest':  return s.sort((a, b) => a.wordCount - b.wordCount);
      case 'title_az':  return s.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '', language));
      case 'title_za':  return s.sort((a, b) => (b.title ?? '').localeCompare(a.title ?? '', language));
      default:          return s;
    }
  }, [viewSessions, sortMode, language]);

  const { groupedSessions, sortedDates: dateGroupOrder } = useArchiveGrouping(sortedSessions, selectedDate);

  const sortedDates = useMemo(() => {
    if (sortMode === 'oldest') return [...dateGroupOrder].reverse();
    return dateGroupOrder;
  }, [dateGroupOrder, sortMode]);

  const isGroupedByDate = sortMode === 'newest' || sortMode === 'oldest';

  return (
    // Владелец 27.10: на телефоне поля задаёт main (px-4), второй px-4 контейнера
    // делал их вдвое шире, чем на остальных вкладках.
    <AdaptiveContainer className={isMobile ? 'px-0' : ''}>
      <motion.div
        initial={{ opacity: 0, transform: "translateY(20px)" }}
        animate={{ opacity: 1, transform: "translateY(0px)" }}
        className="h-screen overflow-hidden flex flex-col relative"
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
      >
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          accept=".txt,.md,.docx"
          multiple
          style={{ display: 'none' }}
        />
        {/* MR-4: min-w-[320px] нужен десктопной колонке, а на телефоне складывался
            с отступами main и давал горизонтальный скролл на 320. */}
        <div className={cn("flex gap-0 flex-1 min-h-0", !isMobile && "min-w-[320px]")}>
          {/* MQ-8: высокую панель календаря прокручивает колонка, а не сама панель — список под
              ней получает свою высоту (70dvh) и остаётся достижим прокруткой колонки. */}
          <div className={cn("flex-1 min-w-0 pr-0 lg:pr-8 flex flex-col min-h-0", isMobile && calendarOpen && "overflow-y-auto")}>
            <div className="shrink-0">
            {isMobile ? (
              <>
                <MobileArchiveHeader
                  title={activeTab === 'notes' ? t('nav_notes') : t('archive_tab_trash')}
                  count={activeTab === 'notes' ? sortedSessions.length : filteredTrashedSessions.length}
                  countLabel={tp('archive_count', activeTab === 'notes' ? sortedSessions.length : filteredTrashedSessions.length)}
                  searchQuery={searchQuery} searchInputRef={searchInputRef} onSearchChange={setSearchQuery}
                  // Ревью 0.10.13: введённый запрос не прячется вместе с полем — иначе
                  // список отфильтрован, а сбросить нечем (смена макета на узкий).
                  searchVisible={mobileSearchVisible || !!searchQuery}
                  onOpenMenu={() => setArchiveMenuOpen(true)}
                  allTags={allTags} selectedTags={selectedTags}
                  onToggleTag={tag => setSelectedTags(prev => (prev.includes(tag) ? prev.filter(x => x !== tag) : [...prev, tag]))}
                />
                <MobileArchiveMenuSheet
                  open={archiveMenuOpen}
                  onClose={() => setArchiveMenuOpen(false)}
                  viewMode={viewMode} onViewModeChange={setViewMode}
                  searchVisible={mobileSearchVisible}
                  // Скрытое поле не фильтрует молча: запрос сбрасывается вместе с ним.
                  onSearchVisibleChange={v => { setMobileSearchVisible(v); if (!v) setSearchQuery(''); }}
                  sortMode={sortMode} onSortModeChange={setSortMode} sortLabels={sortLabels}
                  onOpenTags={() => setShowTagLabelBars(v => !v)}
                  tagsOpen={showTagLabelBars}
                  onOpenCalendar={() => setCalendarOpen(v => !v)}
                  calendarOpen={calendarOpen}
                  activeTab={activeTab} onTabChange={setActiveTab}
                  trashCount={trashedSessions.length}
                  onClearTrash={() => void requestEmptyTrash()}
                />
              </>
            ) : (
              <ArchiveHeader
              title={activeTab === 'notes' ? t('nav_notes') : t('archive_tab_trash')}
              count={activeTab === 'notes' ? sortedSessions.length : filteredTrashedSessions.length}
              countLabel={tp('archive_count', activeTab === 'notes' ? sortedSessions.length : filteredTrashedSessions.length)}
              subtitle={activeTab === 'notes' ? t('archive_subtitle') : t('archive_trash_subtitle')}
              searchQuery={searchQuery} searchInputRef={searchInputRef} onSearchChange={setSearchQuery}
              searchPlaceholder={activeTab === 'notes' ? t('archive_search_placeholder') : t('archive_trash_search_placeholder')}
              viewMode={viewMode} onViewModeChange={setViewMode}
              listLabel={t('archive_list')} gridLabel={t('archive_grid')}
              sortMode={sortMode} onSortModeChange={setSortMode} sortLabels={sortLabels}
              onFilterClick={() => setIsFilterOpen(true)}
              showFilters={showTagLabelBars}
              onToggleFilters={() => setShowTagLabelBars(v => !v)}
              // Временно скрыто, см. TASK-4
              // onImportClick={() => fileInputRef.current?.click()}
              importLabel={t('archive_import')}
              activeTab={activeTab}
              onTabChange={setActiveTab}
              notesTabLabel={t('archive_tab_notes')}
              trashTabLabel={t('archive_tab_trash')}
              trashCount={trashedSessions.length}
            />
            )}
            {isMobile && activeTab === 'notes' && calendarOpen && (
              <MobileInlinePanel testId="archive-calendar-panel" title={t('archive_menu_calendar')} onClose={() => setCalendarOpen(false)}>
                <div className="space-y-5">
                  <ArchiveSidebarContent
                    filteredByFilters={filteredByFilters} streakDays={filteredStreakDays} statsTitle={statsTitle}
                    onReset={hasActiveFilter ? resetStatsFilter : undefined}
                    sessions={sessions} sessionsByDate={sessionsByDate} wordsByDate={wordsByDate} selectedDate={selectedDate}
                    onSelectDate={setSelectedDate} onSelectMonth={setSelectedMonth}
                    wordCloud={wordCloud} maxCount={maxCount} onWordClick={setSearchQuery} collapseCloud flat
                  />
                </div>
              </MobileInlinePanel>
            )}
            {activeTab === 'notes' && (
              isMobile ? (
                // Аудит 03.12 обл. 8 Н-2: панель открывается и без тегов и меток — с объяснением
                // и «+ Новая метка»; прежде «Теги» в меню не делали ничего.
                showTagLabelBars && (
                  <MobileInlinePanel testId="archive-tags-panel" title={t('archive_menu_tags')} onClose={() => setShowTagLabelBars(false)}>
                  <div className="flex flex-col [&>div:last-child]:!border-b-0">
                    {allTags.length === 0 && profileLabels.length === 0 && (
                      <p className="py-3 text-[14px] text-text-main/60" data-testid="archive-tags-empty">{t('archive_tags_empty')}</p>
                    )}
                    <ArchiveTagBar
                      allTags={allTags}
                      selectedTags={selectedTags}
                      tagCounts={tagCounts}
                      onToggleTag={tag => setSelectedTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag])}
                      renamingTag={tagEditor.renamingTag} renameTagValue={tagEditor.renameTagValue}
                      setRenameTagValue={tagEditor.setRenameTagValue}
                      onStartRename={(tag) => void tagEditor.startRenameTag(tag)} onRenameSubmit={(tag, newName) => void tagEditor.handleRenameTag(tag, newName)}
                      onRenameCancel={() => tagEditor.setRenamingTag(null)} onDeleteTag={tag => void tagEditor.requestDeleteTag(tag)}
                      onResetTags={() => setSelectedTags([])} showControls={false} t={t}
                      labelKey="archive_tags_only"
                      variant="sheet"
                    />
                    <ArchiveLabelBar
                      labels={profileLabels} selectedLabels={selectedLabels} onToggleLabel={toggleLabel}
                      labelCounts={labelCounts}
                      addingLabel={labelEditor.addingLabel} setAddingLabel={labelEditor.setAddingLabel}
                      newLabelName={labelEditor.newLabelName} setNewLabelName={labelEditor.setNewLabelName}
                      newLabelColor={labelEditor.newLabelColor} setNewLabelColor={labelEditor.setNewLabelColor}
                      onAddLabel={labelEditor.handleAddLabel}
                      editingLabelId={labelEditor.editingLabelId} setEditingLabelId={labelEditor.setEditingLabelId}
                      editLabelName={labelEditor.editLabelName} setEditLabelName={labelEditor.setEditLabelName}
                      editLabelColor={labelEditor.editLabelColor} setEditLabelColor={labelEditor.setEditLabelColor}
                      onUpdateLabel={labelEditor.handleUpdateLabel} onDeleteLabel={id => void labelEditor.requestDeleteLabel(id)}
                      showControls={false} t={t}
                      variant="sheet"
                    />
                    {(allTags.length > 0 || profileLabels.length > 0) && (
                      <p className="pt-2 text-[13px] text-text-main/50">{t('archive_tags_hold_hint')}</p>
                    )}
                  </div>
                  </MobileInlinePanel>
                )
              ) : (
                showTagLabelBars && (
                  <>
                    <ArchiveTagBar
                      allTags={allTags}
                      selectedTags={selectedTags}
                      tagCounts={tagCounts}
                      onToggleTag={tag => setSelectedTags(prev => prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag])}
                      renamingTag={tagEditor.renamingTag} renameTagValue={tagEditor.renameTagValue}
                      setRenameTagValue={tagEditor.setRenameTagValue}
                      onStartRename={(tag) => void tagEditor.startRenameTag(tag)} onRenameSubmit={(tag, newName) => void tagEditor.handleRenameTag(tag, newName)}
                      onRenameCancel={() => tagEditor.setRenamingTag(null)} onDeleteTag={tag => void tagEditor.requestDeleteTag(tag)}
                      onResetTags={() => setSelectedTags([])} showControls={!!user} t={t}
                    />
                    <ArchiveLabelBar
                      labels={profileLabels} selectedLabels={selectedLabels} onToggleLabel={toggleLabel}
                      labelCounts={labelCounts}
                      addingLabel={labelEditor.addingLabel} setAddingLabel={labelEditor.setAddingLabel}
                      newLabelName={labelEditor.newLabelName} setNewLabelName={labelEditor.setNewLabelName}
                      newLabelColor={labelEditor.newLabelColor} setNewLabelColor={labelEditor.setNewLabelColor}
                      onAddLabel={labelEditor.handleAddLabel}
                      editingLabelId={labelEditor.editingLabelId} setEditingLabelId={labelEditor.setEditingLabelId}
                      editLabelName={labelEditor.editLabelName} setEditLabelName={labelEditor.setEditLabelName}
                      editLabelColor={labelEditor.editLabelColor} setEditLabelColor={labelEditor.setEditLabelColor}
                      onUpdateLabel={labelEditor.handleUpdateLabel} onDeleteLabel={id => void labelEditor.requestDeleteLabel(id)}
                      savingNewLabel={labelEditor.savingNewLabel} savingEditedLabel={labelEditor.savingEditedLabel}
                      showControls={!!user} t={t}
                    />
                  </>
                )
              )
            )}
            {listState.status === 'partial' && (
              <LoadNotice variant="row" className="mt-4" text={t('archive_cloud_load_error')} onRetry={listState.retry} />
            )}
            {daysUnknown && (
              <LoadNotice variant="row" className="mt-4" text={t('archive_days_load_error')} onRetry={() => void fetchSessions()} />
            )}
            {activeTab === 'notes' && !searchQuery && <OnThisDayCard sessions={filteredByFilters} userId={userId} onOpen={s => openNote(s, false)} />}
            </div>
            {activeTab === 'trash' ? (
              <div className="mt-4 flex-1 min-h-0 pr-1">
                {/* Дейлик 19.11 Н-2: сбой чтения — не «Корзина пуста»; пока читаем — тоже
                    не «пуста». Ветки разбирает LoadStateView; плашка об облаке — общая
                    для вкладок, выше, поэтому при частичном отказе здесь просто нет «пусто». */}
                <LoadStateView
                  state={mapLoadState(listState, () => filteredTrashedSessions, list => list.length === 0)}
                  loading={null}
                  error={retry => <LoadNotice variant="panel" className="rounded-3xl border-accent-danger/30" text={t('archive_load_error')} onRetry={retry} />}
                  errorWithData={retry => <LoadNotice variant="row" className="mb-3" text={t('archive_load_error')} onRetry={retry} />}
                  partial={() => null}
                  empty={
                    <div className="py-12">
                      <EmptyState icon={Trash2} title={t('archive_trash_empty')} description={t('archive_trash_empty_desc')} />
                    </div>
                  }
                >
                  {(list, notice) => (<>
                    {notice}
                    {list.length > 0 && (
                    <ArchiveTrashView
                      trashedSessions={list}
                      onRestore={handleRestoreSession}
                      onDeletePermanently={s => void requestPermanentDelete(s)}
                      onEmptyTrash={() => void requestEmptyTrash()}
                      onOpenPreview={s => openNote(s, false)}
                      dateLocale={dateLocale}
                      t={t}
                      tp={tp}
                      isMobile={isMobile}
                    />
                    )}
                  </>)}
                </LoadStateView>
              </div>
            ) : (<>
              {unanalysedOnly && (
                <div data-testid="archive-unanalysed-bar" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-main/70">
                  <span>{analysedMap
                    ? t('archive_filter_unanalysed', { count: String(viewSessions.length) })
                    : analysedFailed ? t('archive_filter_unanalysed_unknown') : t('archive_filter_unanalysed', { count: '…' })}</span>
                  <button
                    type="button"
                    onClick={() => setArchiveParams(prev => { const next = new URLSearchParams(prev); next.delete('filter'); return next; }, { replace: true })}
                    className={cn('underline hover:text-text-main', isMobile && 'min-h-11')}
                  >
                    {t('archive_filter_show_all')}
                  </button>
                </div>
              )}
              <div className={cn("mt-4 pr-1", isMobile && calendarOpen ? "h-[70dvh] shrink-0" : "flex-1 min-h-0")}>
                <ArchiveNoteList
                  viewMode={viewMode} state={mapLoadState(listState, () => sortedSessions, list => list.length === 0)}
                  groupedSessions={groupedSessions} sortedDates={sortedDates} dateLocale={dateLocale}
                  labels={profileLabels} userId={userId} searchQuery={searchQuery}
                  hasActiveFilter={hasActiveFilter}
                  isGroupedByDate={isGroupedByDate}
                  onOpen={s => openNote(s, true)} onDelete={s => void requestTrash(s)}
                  onTagsChange={(s, tags) => void handleTagsChange(s, tags)} onTitleChange={(s, title) => void handleTitleChange(s, title)}
                  onDateChange={(s, date) => void handleDateChange(s, date)} onLabelChange={(s, label) => void handleLabelChange(s, label)}
                  onStorageChange={() => void fetchSessions()} t={t} language={language}
                  allTags={allTags} onClearSearch={() => setSearchQuery('')}
                  onAnalyzeNote={id => NoteAnalysisService.analyze(id)}
                  onClearAnalysis={id => NoteAnalysisService.clearAnalysis(id)}
                  loadAiProcessedMap={() => AISummaryService.hasAll()}
                />
              </div>
            </>)}
          </div>
          <Suspense fallback={null}>
            <ArchiveSidebar
              filteredByFilters={filteredByFilters} streakDays={filteredStreakDays} statsTitle={statsTitle}
              onReset={hasActiveFilter ? resetStatsFilter : undefined}
              sessions={sessions} sessionsByDate={sessionsByDate} wordsByDate={wordsByDate} selectedDate={selectedDate}
              onSelectDate={setSelectedDate} onSelectMonth={setSelectedMonth}
              wordCloud={wordCloud} maxCount={maxCount} onWordClick={setSearchQuery}
            />
          </Suspense>
          <AnimatePresence>
            { /* R5 (emil-review, хвост MQ-15): затемнение десктопного превью
                стояло вне AnimatePresence и появлялось/пропадало рывком. Теперь
                оно в том же блоке и гаснет за 200 мс вместе с окном. Что
                меняется на десктопе: только появление и исчезновение подложки
                (200 мс по прозрачности); сама карточка превью, её содержимое и
                слои не тронуты, на телефоне этого слоя нет. */}
            {previewSession && (
              /* not-a-modal: preview backdrop */
              <motion.div
                key="preview-backdrop"
                className="fixed inset-0 z-40 bg-black/20"
                onClick={() => setPreviewSession(null)}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              />
            )}
            {previewSession && (
              <Suspense fallback={null}>
                <DocumentPreview
                session={previewSession} onClose={() => setPreviewSession(null)}
                arrival={!morphOn ? 'slide' : previewSession.id === morphedId ? 'morph' : 'fade'}
                onBack={backFromReader}
                context={previewContext}
                onContinue={s => closePanelsForNavigation(() => void navigate('/', { state: { sessionToContinue: s } }))}
                onTagsChange={(s, tags) => void handleTagsChange(s, tags)} onLabelChange={(s, label) => void handleLabelChange(s, label)}
                onAddLabel={addLabel} labels={profileLabels} allTags={allTags}
                onTitleChange={(s, title) => void handleTitleChange(s, title)}
                onDelete={s => void requestTrash(s)} onStorageChange={() => void fetchSessions()}
                onAnalyzeNote={id => NoteAnalysisService.analyze(id)}
                onClearAnalysis={id => NoteAnalysisService.clearAnalysis(id)}
                fetchSummary={async id => (await AISummaryService.get(id)) ?? null}
                fetchRelatedNotes={id => findRelatedNotes({ docId: id }, { maxResults: 4 })}
              />
              </Suspense>
            )}
          </AnimatePresence>
          <AnimatePresence>
            {isFilterOpen && (
              <MobileArchiveSidebarSheet
                isOpen={isFilterOpen}
                onClose={() => setIsFilterOpen(false)}
                filteredByFilters={filteredByFilters}
                streakDays={filteredStreakDays}
                statsTitle={statsTitle}
                onReset={hasActiveFilter ? resetStatsFilter : undefined}
                sessions={sessions}
                sessionsByDate={sessionsByDate}
                wordsByDate={wordsByDate}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onSelectMonth={setSelectedMonth}
                wordCloud={wordCloud}
                maxCount={maxCount}
                onWordClick={(w) => { setSearchQuery(w); setIsFilterOpen(false); }}
              />
            )}
          </AnimatePresence>
        </div>

        {dragActive && (
          <ImportDropOverlay
            onDragEnter={handleDrag}
            onDragOver={handleDrag}
            onDragLeave={handleDrag}
            onDrop={handleDrop}
          />
        )}
      </motion.div>
    </AdaptiveContainer>
  );
}
