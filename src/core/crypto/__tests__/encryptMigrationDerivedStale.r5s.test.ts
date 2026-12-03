// Аудит 03.12 правило 5 Н-1, соседи: «Зашифровать всё» писало сводки upsert'ом из снимка
// начала прохода — сводку, снятую за время прохода (скрытие заметки → уборка),
// возвращало в облако. Теперь строка под каноническим номером пишется условно по
// серверной отметке. Мутация: вернуть безусловный saveSummary — красный.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded } from '../cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { encryptAllExistingNotes } from '../encryptMigration';

const uid = 'user_r5s';
const STAMP = '2026-12-01T00:00:00.000Z';
const doc = (uuid: string) => ({
  uuid, user_id: uid, title: 't', tags: [], mood: null, _encrypted: true,
  excluded_from_ai: false, trashed_at: null, deleted_at: null, label_id: null,
  current_version: 1, total_words: 3, total_duration: 10, sessions_count: 1,
  first_session_at: STAMP, last_session_at: STAMP,
});
const summary = (id: string) => ({ user_id: uid, document_id: id, summary: `MARKER_R5S_${id}`, _encrypted: false, stamped_at: STAMP });

describe('r5s: сводки при перешифровке против уборки за время прохода', () => {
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
    ic.postgres.setRows('ai_summaries', [summary('doc-s1'), summary('doc-s2')]);
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('сводку сняли, пока проход шифровал соседнюю, — в облако она не возвращается', async () => {
    let removed = false;
    ic.onRequest = async (table, op) => {
      if (removed || table !== 'ai_summaries' || op === 'select') return;
      removed = true;
      ic.postgres.setRows('ai_summaries', ic.postgres.getRows('ai_summaries').filter(r => r.document_id !== 'doc-s2'));
    };
    await encryptAllExistingNotes(uid);
    expect(removed).toBe(true);
    expect(ic.postgres.getRows('ai_summaries').map(r => r.document_id)).toEqual(['doc-s1']);
  });

  it('КОНТРОЛЬ: без правок обе сводки запечатаны', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.errors).toBe(0);
    expect(ic.postgres.getRows('ai_summaries').every(r => r._encrypted === true)).toBe(true);
  });

  // A36-8: заметка под надгробием, её сводка открыта. Условная UPDATE под политикой 0035
  // (`d.deleted_at is null`) задевает 0 строк без ошибки — здесь это отметка, ушедшая
  // вперёд на втором UPDATE. Мутация: убрать сверку надгробия в ветке «не запечатано» → красный.
  it('сводка удалённой заметки: запечатать нельзя — удаляется, ошибок нет', async () => {
    ic.postgres.setRows('documents', [doc('doc-s1'), { ...doc('doc-s2'), deleted_at: STAMP }]);
    let updates = 0;
    ic.onBeforeRequest = (table, op) => {
      if (table !== 'ai_summaries' || op !== 'update' || ++updates !== 2) return;
      ic.postgres.setRows('ai_summaries', ic.postgres.getRows('ai_summaries').map(r => (r.document_id === 'doc-s2' ? { ...r, stamped_at: '2026-12-02T00:00:00.000Z' } : r)));
    };
    const progress = await encryptAllExistingNotes(uid);
    expect(updates).toBeGreaterThanOrEqual(2);
    expect(progress.errors).toBe(0);
    expect(ic.postgres.getRows('ai_summaries').map(r => r.document_id)).toEqual(['doc-s1']);
  });
});
