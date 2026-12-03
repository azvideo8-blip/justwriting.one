// Аудит 03.12 (правило 5 Н-1; мутации — полный снимок строки заметки без условия, слепой saveLocalStoreRecord в проходе сторов — красные), правило 5, Н-1: миграция «Зашифровать всё» пишет строку заметки
// из снимка, прочитанного в начале прохода, вслепую поверх правок, сделанных за
// время прохода (здесь — тем же устройством через настоящие писатели).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded, maybeDecrypt } from '../cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { encryptAllExistingNotes } from '../encryptMigration';
import { DocumentService } from '../../services/DocumentService';

const uid = 'user_audit_r5a';
const row = (uuid: string, title: string) => ({
  uuid, user_id: uid, title, tags: [], mood: null, _encrypted: false,
  excluded_from_ai: false, trashed_at: null, deleted_at: null, label_id: null,
  current_version: 1, total_words: 3, total_duration: 10, sessions_count: 1,
  first_session_at: '2026-01-01T00:00:00.000Z', last_session_at: '2026-01-01T00:00:00.000Z',
});

describe('r5a: encryption migration vs edits made during the pass', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'a@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    ic.postgres.setRows('documents', [row('doc-a', 'MARKER_R5A_A'), row('doc-b', 'MARKER_R5A_OLD')]);
    ic.postgres.setRows('versions', []);
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('title and «hidden from AI» set on note B while the pass works on note A survive the pass', async () => {
    let edited = false;
    ic.onRequest = async (table, op) => {
      // Первое чтение версий = проход занят заметкой A; снимок B уже в памяти.
      if (edited || table !== 'versions' || op !== 'select') return;
      edited = true;
      await DocumentService.updateTitle(uid, 'doc-b', 'MARKER_R5A_NEW');
      await DocumentService.updateExcludedFromAI(uid, 'doc-b', true);
    };
    const progress = await encryptAllExistingNotes(uid);
    expect(edited).toBe(true);
    expect(progress.errors).toBe(0);

    const b = ic.postgres.getRows('documents').find(r => r.uuid === 'doc-b')!;
    const dec = await maybeDecrypt({ title: b.title, _encrypted: b._encrypted }, ['title'], []);
    expect.soft(dec.title).toBe('MARKER_R5A_NEW');
    expect.soft(b.excluded_from_ai).toBe(true);
  });

  it('sibling: a store record re-sent sealed by another device during the pass is not overwritten by the old snapshot', async () => {
    const { encryptContent, getSessionKey } = await import('../encrypt');
    ic.postgres.setRows('documents', []);
    ic.postgres.setRows('local_store_records', [
      { user_id: uid, store: 'aiCommitments', key: 'c1', payload: { data: '{"text":"MARKER_R5A_C1"}', updatedAt: 1 }, deleted: false, stamped_at: '2026-12-01T00:00:00.000Z' },
      { user_id: uid, store: 'aiCommitments', key: 'c2', payload: { data: '{"text":"MARKER_R5A_C2_OLD"}', updatedAt: 1 }, deleted: false, stamped_at: '2026-12-01T00:00:00.000Z' },
    ]);
    let edited = false;
    ic.onRequest = async (table, op) => {
      if (edited || table !== 'local_store_records' || op === 'select') return;
      edited = true;
      // Другое устройство (сейф открыт) выгрузило новую версию c2 — уже шифротекстом.
      const rows = ic.postgres.getRows('local_store_records');
      const c2 = rows.find(r => r.key === 'c2')!;
      c2.payload = { data: await encryptContent('{"text":"MARKER_R5A_C2_NEW"}', getSessionKey()!), updatedAt: 2, _encrypted: true };
      c2.stamped_at = '2026-12-02T00:00:00.000Z'; // триггер 0037 на правке другого устройства
      ic.postgres.setRows('local_store_records', rows);
    };
    await encryptAllExistingNotes(uid);
    expect(edited).toBe(true);
    const c2 = ic.postgres.getRows('local_store_records').find(r => r.key === 'c2')!;
    const dec = await maybeDecrypt(c2.payload as Record<string, unknown>, ['data'], []);
    expect(dec.data).toBe('{"text":"MARKER_R5A_C2_NEW"}');
  });

  it('control: without edits the pass seals both rows', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.errors).toBe(0);
    for (const r of ic.postgres.getRows('documents')) {
      expect(r._encrypted).toBe(true);
      expect(String(r.title)).not.toContain('MARKER_R5A');
    }
  });
});

// Правило 5 Н-1, черновик (владелец 03.12 — «сделай»): набранное за время прохода
// draftWriter пишет уже шифротекстом; снимок начала прохода его не затирает.
// Мутация: вернуть upsert черновика в executeMigrationBatch — красный.
describe('r5a: черновик, набранный за время прохода', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'a@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    ic.postgres.setRows('documents', []);
    ic.postgres.setRows('versions', []);
    ic.postgres.setRows('drafts', [{ user_id: uid, title: 't', content: 'MARKER_R5A_DRAFT_OLD', _encrypted: false }]);
  });
  afterEach(() => { ic.uninstallMocks(); clearSessionKey(); setEncryptionEnabled(uid, false); setProfileLoaded(uid, false); });

  it('новый текст черновика не затирается старым снимком', async () => {
    const { encryptContent, getSessionKey } = await import('../encrypt');
    let typed = false;
    ic.onRequest = async (table, op) => {
      // onRequest харнеса — после операции: снимок черновика уже прочитан, человек печатает.
      if (typed || table !== 'drafts' || op !== 'select') return;
      typed = true;
      const rows = ic.postgres.getRows('drafts');
      rows[0]!.content = await encryptContent('MARKER_R5A_DRAFT_NEW', getSessionKey()!);
      rows[0]!._encrypted = true;
      ic.postgres.setRows('drafts', rows);
    };
    await encryptAllExistingNotes(uid);
    expect(typed).toBe(true);
    const row = ic.postgres.getRows('drafts')[0]!;
    const dec = await maybeDecrypt({ content: row.content, _encrypted: row._encrypted }, ['content'], []);
    expect(dec.content).toBe('MARKER_R5A_DRAFT_NEW');
  });
});
