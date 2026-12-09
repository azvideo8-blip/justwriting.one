import type { AppUser } from '../auth/types';
import { Session, Document } from '../../types';
import { LocalDocumentService } from './LocalDocumentService';
import { DocumentService } from './DocumentService';
import { isUnreadableCloudList } from './cloudListPartial';
import { LocalVersionService } from './LocalVersionService';
import { VersionService, isVersionContentTooLarge } from './VersionService';
import { cloudNoteSittings } from './cloudNoteSittings';
import { maybeDecrypt, DecryptionError, getEncryptionEnabled } from '../crypto/cryptoHelpers';
import { toDate } from '../utils/dateUtils';
import { pendingRemovalIds } from './syncQueueOps';
import { reportError } from '../../shared/errors/reportError';
import { getLocalDb } from '../storage/localDb';
import { watchLocalDbStall } from '../storage/localDbStall';
import pLimit from 'p-limit';

interface LoadedSession extends Session {
  _linkedCloudId?: string | undefined;
  _hasCloudCopy?: boolean | undefined;
  _totalWords?: number | undefined;
  _totalDuration?: number | undefined;
  _sessionsCount?: number | undefined;
  _firstSessionAt?: number | undefined;
  _locked?: boolean | undefined;
  _decryptionError?: boolean | undefined;
  _contentError?: boolean | undefined;
  // The list view deliberately does not fetch version text for cloud-only notes
  // (one read per note on every archive load). "Not fetched yet" is NOT "empty":
  // anything that consumes `content` — preview, export — must load it first or
  // treat the note as unavailable. Writing it out as empty is data loss on a
  // note that is perfectly intact in the cloud.
  _contentNotLoaded?: boolean | undefined;
  _hasPendingSync?: boolean | undefined;
  trashedAt?: number | undefined;
}

interface LoadResult {
  sessions: LoadedSession[];
  cloudLoadFailed: boolean;
  /** Версии сегодняшней облачной заметки не прочитались — дни и слова письма неполны. */
  daysUnknown: boolean;
}

type LocalDoc = Awaited<ReturnType<typeof LocalDocumentService.getDocumentsByOwner>>[number];

/** Строка архива из локального документа — одна для полного чтения и для обновления строк. */
async function buildLocalRow(
  doc: LocalDoc,
  userId: string,
  sittingsMap: Map<string, import('../../types').SessionSitting[]> | undefined,
  pendingDocIds: ReadonlySet<string>,
  opts: { withContent: boolean; onDaysUnknown?: () => void },
): Promise<LoadedSession> {
  const { withContent } = opts;
  let content = '';
  let _contentError = false;
  let _contentNotLoaded = false;
  let sessionWordsAdded: number | undefined;
  let sittings: import('../../types').SessionSitting[] | undefined;
  const docSittings = sittingsMap?.get(doc.id);
  if (docSittings && docSittings.length > 0) {
    sittings = docSittings;
    sessionWordsAdded = docSittings[docSittings.length - 1]?.wordsAdded;
  } else if (!sittingsMap) {
    try {
      const fallbackDocSittings = await LocalVersionService.getDocumentSittings(doc.id, userId);
      if (fallbackDocSittings.length > 0) {
        sittings = fallbackDocSittings;
        sessionWordsAdded = fallbackDocSittings[fallbackDocSittings.length - 1]?.wordsAdded;
      } else {
        const latestMeta = await LocalVersionService.getLatestVersionMeta(doc.id, userId);
        sessionWordsAdded = latestMeta?.wordsAdded;
      }
    } catch {
      // WD-1: подходы не прочитались ни разом, ни по одной — дни письма неизвестны,
      // а не «день заметки» (журнал главного так и говорил; профиль молча считал).
      opts.onDaysUnknown?.();
      sittings = undefined;
      sessionWordsAdded = (await LocalVersionService.getLatestVersionMeta(doc.id, userId).catch(() => null))?.wordsAdded;
    }
  }
  try {
    if (withContent) {
      const read = await readLocalContent(doc.id, userId, doc.totalWords);
      if (read === null) _contentError = true;
      else content = read;
    } else {
      // «Не читали» — не «не смогли прочитать»: _contentError означает
      // потерю (AUD-5), поэтому при пропуске ставим только флаг
      // незагруженности, а потребители текста догружают его сами.
      _contentNotLoaded = true;
    }
  } catch (contentErr) { reportError(contentErr, { action: 'loadAllSessions_localContent', documentId: doc.id }); _contentError = true; }
  const createdAt = toDate(doc.lastSessionAt) ?? new Date();
  const isEncrypted = Boolean(getEncryptionEnabled(doc.guestId));
  const isTooLarge = Boolean(
    doc.isTooLargeForSync ||
    (withContent && content && isVersionContentTooLarge(content, isEncrypted))
  );
  return {
    id: doc.id,
    userId: doc.guestId,
    content,
    duration: doc.totalDuration,
    wordCount: doc.totalWords,
    sessionWordsAdded,
    sittings,
    charCount: 0,
    wpm: 0,
    title: doc.title,
    tags: doc.tags,
    labelId: doc.labelId ?? undefined,
    createdAt,
    sessionStartTime: doc.lastSessionAt,
    _isLocal: true,
    _linkedCloudId: doc.linkedCloudId || undefined,
    _hasCloudCopy: !!doc.linkedCloudId,
    _hasPendingSync: isTooLarge ? false : pendingDocIds.has(doc.id),
    _isTooLargeForSync: isTooLarge ? true : undefined,
    // D-5: по «только на устройстве» иконка облака обязана предлагать
    // загрузку, а не молча отказывать.
    _localOnly: doc.localOnly === true && !doc.unlinkedByTombstone ? true : undefined,
    _totalWords: doc.totalWords,
    _totalDuration: doc.totalDuration,
    _sessionsCount: doc.sessionsCount,
    _firstSessionAt: doc.firstSessionAt,
    excludedFromAI: doc.excludedFromAI ?? false,
    trashedAt: doc.trashedAt,
    mood: doc.mood,
    ...( _contentError ? { _contentError: true } : {}),
    ...(_contentNotLoaded ? { _contentNotLoaded: true } : {}),
  };
}

async function readPendingDocIds(userId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  // DY10-9: «Заметки» висели на чтении локальной базы без ошибки.
  const db = await watchLocalDbStall('loadAllSessions_openDb', getLocalDb(userId));
  const queue = await watchLocalDbStall('loadAllSessions_syncQueue', db.getAll('syncQueue'));
  for (const item of queue) {
    if (item.documentId && !item.id.startsWith('lock_cloud_')) ids.add(item.documentId);
  }
  return ids;
}

/**
 * Тихое обновление открытого архива: строки только названных заметок и только из
 * локальной базы — забор кладёт применённые заметки туда раньше, чем о них говорит.
 * Ищет по местному id, uuid и облачному id. `matched` — все ключи найденных
 * документов: облачная строка с таким ключом уступает локальной копии.
 * Сбой чтения базы — исключение: «нет ответа» ≠ «заметки нет».
 */
export async function loadSessionsByIds(
  userId: string,
  // Только uid: журнал главного зовёт загрузчик без объекта пользователя.
  user: Pick<AppUser, 'uid'> | null,
  ids: readonly string[],
): Promise<{ rows: LoadedSession[]; matched: Set<string>; daysUnknown: boolean }> {
  const want = new Set(ids);
  // Ревью 0.11.45: подходы строки не прочитались — как у полного чтения, «дни неизвестны».
  let daysUnknown = false;
  let pendingDocIds = new Set<string>();
  try {
    pendingDocIds = await readPendingDocIds(userId);
  } catch (err) {
    reportError(err, { action: 'loadSessionsByIds_syncQueue' });
  }
  const rows: LoadedSession[] = [];
  const matched = new Set<string>();
  const seen = new Set<string>();
  for (const uid of user ? [...new Set([user.uid, userId])] : [userId]) {
    const docs = await watchLocalDbStall('loadSessionsByIds_documents', LocalDocumentService.getDocumentsByOwner(uid));
    for (const doc of docs) {
      const keys = [doc.id, doc.uuid, doc.linkedCloudId].filter((k): k is string => Boolean(k));
      if (seen.has(doc.id) || !keys.some(k => want.has(k))) continue;
      seen.add(doc.id);
      for (const k of keys) matched.add(k);
      rows.push(await buildLocalRow(doc, userId, undefined, pendingDocIds, { withContent: true, onDaysUnknown: () => { daysUnknown = true; } }));
    }
  }
  return { rows, matched, daysUnknown };
}

export async function loadAllSessions(
  userId: string,
  // Только uid: журнал главного зовёт загрузчик без объекта пользователя.
  user: Pick<AppUser, 'uid'> | null,
  opts?: { withContent?: boolean },
): Promise<LoadResult> {
  // AUD-24: тексты нужны архиву и экспорту, а статистике — счётчики, которые
  // и так лежат в записи документа. Раньше открытие профиля расшифровывало
  // весь архив, чтобы нарисовать число слов, уже посчитанное при сохранении.
  const withContent = opts?.withContent ?? false;
  const allSessions: LoadedSession[] = [];
  const seenIds = new Set<string>();
  let cloudLoadFailed = false;
  let daysUnknown = false;

  const pendingDocIds = new Set<string>();
  let removalIds = new Set<string>();
  try {
    for (const id of await readPendingDocIds(userId)) pendingDocIds.add(id);
    if (user) removalIds = await pendingRemovalIds(user.uid);
  } catch (err) {
    reportError(err, { action: 'loadAllSessions_syncQueue' });
  }

  // Дейлик 08.12 Н-4: вошедший обычно читает под своим uid — без Set облако и все подходы
  // читались дважды за вызов.
  const idsToQuery = user ? [...new Set([user.uid, userId])] : [userId];

  for (const uid of idsToQuery) {
    const localDocs = await watchLocalDbStall('loadAllSessions_documents', LocalDocumentService.getDocumentsByOwner(uid));
    const localByCloudId = new Set(localDocs.filter(d => d.linkedCloudId).map(d => d.linkedCloudId!));
    // Второй ключ дедупликации — канонический uuid. В облаке id документа И
    // ЕСТЬ этот uuid (см. карту полей: id ↔ uuid), а linkedCloudId проставляется
    // только после того, как выгрузка дойдёт до конца.
    //
    // Импорт заметки запускает выгрузку не дожидаясь её (иначе импорт вис бы на
    // сети) и тут же обновляет список. В этот момент облачная строка уже есть, а
    // ссылки на неё локально ещё нет — и заметка показывалась ДВАЖДЫ: один раз
    // локальная с текстом, второй раз облачная с пустым content, потому что
    // версии ещё не доехали. Человеку приходилось удалять пустую копию руками.
    const localUuids = new Set(localDocs.map(d => d.uuid).filter(Boolean));

    // E-7: Batch-read sittings for all local docs in one cursor scan
    let sittingsMap: Map<string, import('../../types').SessionSitting[]> | undefined;
    try {
      sittingsMap = await LocalVersionService.getAllDocumentSittings(userId);
    } catch (err) {
      reportError(err, { action: 'loadAllSessions_getAllDocumentSittings' });
    }

    for (const doc of localDocs) {
      if (seenIds.has(doc.id)) continue;
      seenIds.add(doc.id);
      allSessions.push(await buildLocalRow(doc, userId, sittingsMap, pendingDocIds, { withContent, onDaysUnknown: () => { daysUnknown = true; } }));
    }

    if (user && uid === user.uid) {
      let cloudDocs: Document[] = [];
      try {
        cloudDocs = await DocumentService.getUserDocuments(uid);
      } catch (e) {
        // R-2: битый ряд — прочитанные заметки показываем, облако помечено
        // непрочитанным (D-2 у экспорта, пометка в архиве).
        if (isUnreadableCloudList(e)) cloudDocs = e.docs;
        cloudLoadFailed = true;
        reportError(e, { action: 'loadAllSessions_cloudDocs', uid });
      }

      const cloudSessions = cloudDocs
        .filter(cloudDoc => !localByCloudId.has(cloudDoc.id)
          && !removalIds.has(cloudDoc.id)
          && !localUuids.has(cloudDoc.id)
          && !seenIds.has(cloudDoc.id))
        .map(cloudDoc => {
          seenIds.add(cloudDoc.id);
          const created = toDate(cloudDoc.lastSessionAt) ?? new Date();
          return {
            id: cloudDoc.id,
            userId: uid,
            content: '',
            duration: cloudDoc.totalDuration,
            wordCount: cloudDoc.totalWords,
            charCount: 0,
            wpm: 0,
            title: cloudDoc.title,
            tags: cloudDoc.tags,
            labelId: cloudDoc.labelId ?? undefined,
            createdAt: created,
            sessionStartTime: created.getTime(),
            _isLocal: false,
            _linkedCloudId: cloudDoc.id,
            _hasCloudCopy: true,
            _totalWords: cloudDoc.totalWords,
            _totalDuration: cloudDoc.totalDuration,
            _sessionsCount: cloudDoc.sessionsCount,
            _firstSessionAt: toDate(cloudDoc.firstSessionAt)?.getTime(),
            _contentNotLoaded: true,
            excludedFromAI: cloudDoc.excludedFromAI ?? false,
            mood: cloudDoc.mood,
            trashedAt: cloudDoc.trashedAt ? (toDate(cloudDoc.trashedAt)?.getTime() ?? undefined) : undefined,
            ...(cloudDoc._locked ? { _locked: true } : {}),
            ...(cloudDoc._decryptionError ? { _decryptionError: true } : {}),
          };
        });

      // Тронутые сегодня — подходы из облачных версий, как в журнале главного; старые —
      // днём заметки (так же и там). ponytail: чтение на каждую такую заметку.
      const todayStart = new Date().setHours(0, 0, 0, 0);
      allSessions.push(...await Promise.all(cloudSessions.map(async s => {
        if (s.sessionStartTime < todayStart) return s;
        try {
          const sittings = await cloudNoteSittings(uid, s.id);
          return sittings.length ? { ...s, sittings } : s;
        } catch (e) {
          daysUnknown = true;
          reportError(e, { action: 'loadAllSessions_cloudSittings' }, 'warning');
          return s;
        }
      })));
    }
  }


  allSessions.sort((a, b) => (toDate(b.createdAt)?.getTime() ?? 0) - (toDate(a.createdAt)?.getTime() ?? 0));

  return { sessions: allSessions, cloudLoadFailed, daysUnknown };
}

/**
 * Дейлик 09.12-2 (Н-2): правило Н-1 («слова есть, версий нет — не прочитано») для
 * локальной заметки. Пустая строка `getLatestContent` — и «очищена», и «версий нет»;
 * `null` — второе при ненулевом числе слов. Один вход для всех локальных путей.
 */
export async function readLocalContent(id: string, userId: string | undefined, words: number | undefined): Promise<string | null> {
  const content = await LocalVersionService.getLatestContent(id, userId);
  if (content === '' && (words ?? 0) > 0 && !(await LocalVersionService.hasVersion(id, userId))) return null;
  return content;
}

type ContentFlags = Pick<LoadedSession, 'content' | '_locked' | '_decryptionError' | '_contentError' | '_contentNotLoaded'>;

/**
 * Fetches one cloud note's latest text. This is the work `loadAllSessions`
 * skips: it costs a read per note, so the list view does without it and pays
 * only for the notes actually opened.
 *
 * Returns the same flags the list used to carry, so callers keep telling
 * "locked" and "unreadable" apart from "empty".
 */
export async function loadSessionContent(userId: string, cloudDocumentId: string, words: number | undefined): Promise<ContentFlags> {
  try {
    const latest = await VersionService.getLatestVersion(userId, cloudDocumentId);
    if (latest === 'PARSE_FAILED') {
      // Версия есть, но запись не прошла валидацию. Это не «заметка пуста»:
      // пустой текст без флага уходил бы в экспорт как успешный файл.
      return { content: '', _contentError: true, _contentNotLoaded: false };
    }
    // Дейлик 09.12 Н-1: строка в облаке есть, слова есть, а версий ещё нет (выгрузка с
    // другого устройства идёт) — это «текст не прочитан», а не пустая заметка. `words`
    // обязателен, чтобы ни один вход (превью, лист, «Скачать всё») не забыл правило.
    if (!latest) return (words ?? 0) > 0
      ? { content: '', _contentError: true, _contentNotLoaded: false }
      : { content: '', _contentNotLoaded: false };
    try {
      const decrypted = await maybeDecrypt({ ...latest } as Record<string, unknown>, ['content'], []);
      const content = typeof decrypted.content === 'string' ? decrypted.content : '';
      return { content, _contentNotLoaded: false };
    } catch (decErr) {
      if (decErr instanceof DecryptionError) return { content: '', _decryptionError: true, _contentNotLoaded: false };
      if (decErr instanceof Error && decErr.message.startsWith('LOCKED')) return { content: '', _locked: true, _contentNotLoaded: false };
      throw decErr;
    }
  } catch (e) {
    reportError(e, { action: 'loadSessionContent', documentId: cloudDocumentId });
    return { content: '', _contentError: true, _contentNotLoaded: false };
  }
}

/**
 * Loads the text the list view left out, for every session that still needs it.
 *
 * Export MUST run this first. Both export paths decide what to skip from
 * `_locked` / `_decryptionError` / `_contentError`, and a note whose text was
 * never fetched carries none of them — so it would be written out as an empty
 * file and counted as successfully exported.
 */
export async function hydrateSessionContent<T extends LoadedSession>(sessions: T[], userId: string): Promise<T[]> {
  const limiter = pLimit(5);
  return Promise.all(sessions.map(session => limiter(async () => {
    if (!session._contentNotLoaded) return session;
    // Локальная заметка гидратируется из локальных версий: раньше список всегда
    // нёс её текст, но с AUD-24 (withContent по запросу) текст может быть
    // пропущен — а облачный путь ниже искал бы по локальному id.
    if (session._isLocal) {
      try {
        const content = await readLocalContent(session.id, userId, session.wordCount);
        if (content === null) return { ...session, content: '', _contentError: true as const, _contentNotLoaded: false as const };
        return { ...session, content, _contentNotLoaded: false };
      } catch (e) {
        reportError(e, { action: 'hydrateSessionContent_local', documentId: session.id });
        return { ...session, content: '', _contentError: true as const, _contentNotLoaded: false as const };
      }
    }
    const flags = await loadSessionContent(userId, session.id, session.wordCount);
    return { ...session, ...flags };
  })));
}
