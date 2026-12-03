// Аудит 03.12 (A36-6): «Зашифровать всё» читало векторы без серверной отметки —
// условная запись (sealEmbeddingIfStamped) была недостижима, вектор, снятый за время
// прохода, возвращался в облако из снимка. Мутация: убрать withStamp в
// getUserEmbeddings → красный 1.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded } from '../cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../../core/auth';
import { encryptAllExistingNotes } from '../encryptMigration';

const uid = 'user_r5s';
const STAMP = '2026-12-01T00:00:00.000Z';
const doc = (uuid: string) => ({
  uuid, user_id: uid, title: 't', tags: [], mood: null, _encrypted: true,
  excluded_from_ai: false, trashed_at: null, deleted_at: null, label_id: null,
  current_version: 1, total_words: 3, total_duration: 10, sessions_count: 1,
  first_session_at: STAMP, last_session_at: STAMP,
});
const summary = (id: string) => ({ user_id: uid, document_id: id, vectors_json: '[[0.1,0.2]]', chunk_texts_json: JSON.stringify([`MARKER_A36_${id}`]), model: 'm', dim: 2, content_hash: 'h', _encrypted: false, stamped_at: STAMP });

describe('a36: векторы при перешифровке против уборки за время прохода', () => {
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
    ic.postgres.setRows('documents', [doc('doc-s1'), doc('doc-s2')]);
    ic.postgres.setRows('versions', []);
    ic.postgres.setRows('ai_embeddings', [summary('doc-s1'), summary('doc-s2')]);
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('вектор сняли, пока проход шифровал соседний, — в облако она не возвращается', async () => {
    let removed = false;
    ic.onRequest = async (table, op) => {
      if (removed || table !== 'ai_embeddings' || op === 'select') return;
      removed = true;
      ic.postgres.setRows('ai_embeddings', ic.postgres.getRows('ai_embeddings').filter(r => r.document_id !== 'doc-s2'));
    };
    await encryptAllExistingNotes(uid);
    expect(removed).toBe(true);
    expect(ic.postgres.getRows('ai_embeddings').map(r => r.document_id)).toEqual(['doc-s1']);
  });

  it('КОНТРОЛЬ: без правок оба вектора запечатаны', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.errors).toBe(0);
    expect(ic.postgres.getRows('ai_embeddings').every(r => r._encrypted === true)).toBe(true);
  });
});
