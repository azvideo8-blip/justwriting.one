// Пакет 0.11.37 (A36-6 п. 2): «Зашифровать всё» писало версии upsert'ом из снимка начала
// прохода — версию, удалённую за время прохода (заметку удалили навсегда), вставляло
// обратно. Теперь перешифровка версии — только UPDATE существующей строки.
// Мутация: вернуть upsert в executeMigrationBatch для 'version' → красный 1.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded } from '../cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { encryptAllExistingNotes } from '../encryptMigration';

const uid = 'user_p37v';
const STAMP = '2026-12-01T00:00:00.000Z';
const doc = (uuid: string) => ({
  uuid, user_id: uid, title: 't', tags: [], mood: null, _encrypted: false,
  excluded_from_ai: false, trashed_at: null, deleted_at: null, label_id: null,
  current_version: 2, total_words: 3, total_duration: 10, sessions_count: 1,
  first_session_at: STAMP, last_session_at: STAMP,
});
const ver = (id: number, docUuid: string, version: number) => ({
  id, user_id: uid, document_uuid: docUuid, version, content: `MARKER_P37_${docUuid}_${version}`,
  word_count: 1, duration: 1, wpm: 1, created_at: STAMP, _encrypted: false,
});

describe('p37: версии при перешифровке против удаления за время прохода', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 's@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    ic.postgres.setRows('documents', [doc('doc-v1')]);
    ic.postgres.setRows('versions', [ver(1, 'doc-v1', 1), ver(2, 'doc-v1', 2)]);
    ic.postgres.setRows('ai_summaries', []);
    ic.postgres.setRows('ai_embeddings', []);
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('1. версию удалили, пока проход её шифровал, — в облако она не возвращается', async () => {
    let removed = false;
    ic.onBeforeRequest = (table, op) => {
      if (removed || table !== 'versions' || op === 'select') return;
      removed = true;
      ic.postgres.setRows('versions', ic.postgres.getRows('versions').filter(r => r.version !== 2));
    };
    await encryptAllExistingNotes(uid);
    expect(removed).toBe(true);
    expect(ic.postgres.getRows('versions').map(r => r.version)).toEqual([1]);
  });

  it('КОНТРОЛЬ: без правок обе версии запечатаны', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.errors).toBe(0);
    const rows = ic.postgres.getRows('versions');
    expect(rows).toHaveLength(2);
    expect(rows.every(r => r._encrypted === true && !String(r.content).includes('MARKER_P37'))).toBe(true);
  });
});
