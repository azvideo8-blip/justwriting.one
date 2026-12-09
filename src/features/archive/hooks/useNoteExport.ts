import { useLanguage } from '../../../shared/i18n';
import { useToast } from '../../../shared/components/Toast';
import { reportError } from '../../../shared/errors/reportError';
import { loadSessionContent } from '../../../core/services/UnifiedSessionLoader';
import { exportAsDocx, exportAsMd, exportAsPdf, exportAsTxt, exportRefusalKey, type ExportStrings } from '../../../core/services/ArchiveExportService';
import type { ArchiveSession } from '../types';

export type NoteExportFormat = { key: 'txt' | 'md' | 'pdf' | 'docx'; label: string; run: () => Promise<boolean> };

/** «Сохранить как…» заметки — общее для листа на телефоне и меню «⋯» на десктопе.
 *  `run` → false, если сохранение отказано до записи (заперта, текста нет): лист
 *  тогда остаётся открытым. */
export function useNoteExport(session: ArchiveSession, userId: string): NoteExportFormat[] {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const exportStrings: ExportStrings = {
    date: t('export_header_date'), words: t('export_header_words'), time: t('export_header_time'),
    tags: t('export_header_tags'), untitled: t('export_untitled'), untitledFilename: t('export_filename_default'),
  };
  // Тот же отказ, что в десктопном превью: нечитаемую заметку не сохраняем пустым
  // файлом. R7F-023: причина обязана быть настоящей — запертую заметку показываем
  // как запертую (прежний порядок проверял `_contentNotLoaded`, а useArchiveSessions
  // ставит его и запертым тоже); незагруженный облачный текст докачивается, как это
  // делает десктоп; провал экспорта виден человеку, а не только в консоли.
  const runExport = async (fn: (target: ArchiveSession) => Promise<void> | void): Promise<boolean> => {
    let target = session;
    if (target._locked) {
      showToast(t('archive_export_locked'), 'error');
      return false;
    }
    if (target._contentNotLoaded && !target._isLocal) {
      try {
        target = { ...target, ...(await loadSessionContent(userId, target.id, target.wordCount)) };
      } catch (e) {
        reportError(e, { action: 'noteActionsSheet_loadForExport', id: target.id });
      }
      if (target._locked) {
        showToast(t('archive_export_locked'), 'error');
        return false;
      }
    }
    const refusal = exportRefusalKey(target);
    if (refusal) {
      showToast(t(refusal), 'error');
      return false;
    }
    try {
      await fn(target);
    } catch (e) {
      reportError(e, { action: 'noteActionsSheet_export', id: target.id });
      showToast(t('archive_export_failed'), 'error');
    }
    return true;
  };
  return [
    { key: 'txt', label: t('export_txt'), run: () => runExport(s => exportAsTxt(s, exportStrings)) },
    { key: 'md', label: t('export_md'), run: () => runExport(s => exportAsMd(s, exportStrings)) },
    { key: 'pdf', label: t('export_pdf'), run: () => runExport(s => exportAsPdf(s, exportStrings)) },
    { key: 'docx', label: t('export_docx'), run: () => runExport(s => exportAsDocx(s, exportStrings)) },
  ];
}
