import { Session } from '../../types';
import { loadSessionContent } from './UnifiedSessionLoader';
import { LocalVersionService } from './LocalVersionService';
import { reportError } from '../../shared/errors/reportError';

export type SessionWithContentFlags = Session & {
  _isLocal?: boolean | undefined;
  _contentNotLoaded?: boolean | undefined;
  _locked?: boolean | undefined;
  _decryptionError?: boolean | undefined;
  _contentError?: boolean | undefined;
  _linkedCloudId?: string | undefined;
};

/**
 * Что показать на месте текста заметки. Один разбор флагов на все входы
 * (превью на десктопе, читалка на телефоне): раньше цепочка
 * `_locked ? … : _decryptionError ? … : _contentError ? …` жила копиями, и
 * копии расходились. Текст доступен только в `ready` — «заметка пустая»
 * нельзя нарисовать, не разобрав «не прочиталось» и «ещё читаем».
 */
export type SessionContentState =
  | { kind: 'locked' }
  | { kind: 'undecryptable' }
  | { kind: 'error' }
  | { kind: 'loading' }
  | { kind: 'ready'; content: string };

export function sessionContentState(session: Pick<SessionWithContentFlags, 'content' | '_locked' | '_decryptionError' | '_contentError' | '_contentNotLoaded'>): SessionContentState {
  if (session._locked) return { kind: 'locked' };
  if (session._decryptionError) return { kind: 'undecryptable' };
  if (session._contentError) return { kind: 'error' };
  if (session._contentNotLoaded) return { kind: 'loading' };
  return { kind: 'ready', content: session.content ?? '' };
}

export type SessionContentResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'locked' | 'decryption_error' | 'error' | 'not_found' };

/**
 * Safely accesses or loads the content of a session.
 * If the session's content is already loaded (!session._contentNotLoaded), returns it.
 * If _contentNotLoaded is true, fetches the text from local storage or cloud VersionService.
 * Never treats an unfetched note as an empty string.
 */
export async function getSessionContent(
  session: SessionWithContentFlags,
  userId?: string
): Promise<SessionContentResult> {
  if (session._locked) {
    return { ok: false, reason: 'locked' };
  }
  if (session._decryptionError) {
    return { ok: false, reason: 'decryption_error' };
  }
  if (session._contentError) {
    return { ok: false, reason: 'error' };
  }

  // If content is already present and marked loaded, return it
  if (!session._contentNotLoaded && typeof session.content === 'string') {
    return { ok: true, content: session.content };
  }

  // Unfetched local note: fetch from local versions
  if (session._isLocal) {
    try {
      const content = await LocalVersionService.getLatestContent(session.id, userId);
      if (content === null && (session.wordCount || 0) > 0) {
        return { ok: false, reason: 'error' };
      }
      return { ok: true, content: content || '' };
    } catch (e) {
      reportError(e, { action: 'getSessionContent_local', id: session.id });
      return { ok: false, reason: 'error' };
    }
  }

  // Unfetched cloud note
  if (!userId) {
    return { ok: false, reason: 'error' };
  }

  const cloudId = session._linkedCloudId || session.id;
  try {
    const flags = await loadSessionContent(userId, cloudId, session.wordCount);
    if (flags._locked) return { ok: false, reason: 'locked' };
    if (flags._decryptionError) return { ok: false, reason: 'decryption_error' };
    if (flags._contentError) return { ok: false, reason: 'error' };

    return { ok: true, content: flags.content };
  } catch (e) {
    reportError(e, { action: 'getSessionContent_cloud', id: cloudId });
    return { ok: false, reason: 'error' };
  }
}
