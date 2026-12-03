// Аудит 03.12 (правило 5 Н-3; мутация — конверт только из data/updatedAt — красный), правило 5, Н-4: миграция «Зашифровать всё» переписывает страничную
// запись ИИ-стора как {data, updatedAt} — номер страницы и totalPages теряются,
// и читатель страниц (localStorePages.selectCloudVersion) больше не собирает запись.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setEncryptionEnabled, setProfileLoaded, maybeDecrypt } from '../cryptoHelpers';
import { generateDataKey, setSessionKey, clearSessionKey } from '../encrypt';
import { FaultInterceptor } from '../../../testing/faultHarness/faultInterceptor';
import * as authModule from '../../auth';
import { encryptAllExistingNotes } from '../encryptMigration';
import { selectCloudVersion } from '../../services/localStorePages';

const uid = 'user_audit_r5d';

describe('r5d: encryption migration vs a paged store record', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'd@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    ic.postgres.setRows('documents', []);
    // Запись > 500 КБ, выгруженная до сейфа: две открытые страницы (формат SYNC-4).
    ic.postgres.setRows('local_store_records', [0, 1].map(i => ({
      user_id: uid, store: 'aiChatMemory', key: `big#${i}`, deleted: false, stamped_at: '2026-12-01T00:00:00.000Z',
      payload: { data: i === 0 ? '{"text":"MARKER_R5D_' : 'TAIL"}', updatedAt: 5, page: i, totalPages: 2 },
    })));
  });
  afterEach(() => {
    ic.uninstallMocks();
    clearSessionKey();
    setEncryptionEnabled(uid, false);
    setProfileLoaded(uid, false);
  });

  it('control: before the pass the pages assemble', () => {
    const rows = ic.postgres.getRows('local_store_records').map(r => ({ key: String(r.key), payload: r.payload as Record<string, unknown> }));
    expect(selectCloudVersion(rows as never, false)?.kind).toBe('pages');
  });

  it('after the pass the pages still assemble', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.encrypted).toBe(2);
    const rows = ic.postgres.getRows('local_store_records').map(r => ({ key: String(r.key), payload: r.payload as Record<string, unknown> }));
    for (const r of rows) expect(r.payload._encrypted).toBe(true);
    expect(selectCloudVersion(rows as never, false)?.kind).toBe('pages');
  });
});

// Ревью 0.11.36 (тот же класс, что Н-3): head разговора, сегмент и манифест перешифровка
// заворачивала целиком в `data` — читатель (head === true, messages) их больше не узнавал.
// Мутация: вернуть «нет data/chunk — целиком в data» для всех форм — красный.
describe('перешифровка сохраняет форму строк разговора', () => {
  let ic: FaultInterceptor;
  beforeEach(async () => {
    vi.restoreAllMocks();
    ic = new FaultInterceptor();
    ic.installMocks();
    vi.spyOn(authModule, 'getCurrentUser').mockReturnValue({ uid, email: 'd@example.test' } as never);
    setProfileLoaded(uid, true);
    setSessionKey(await generateDataKey());
    setEncryptionEnabled(uid, true);
    localStorage.clear();
    ic.postgres.setRows('documents', []);
    const row = (key: string, payload: Record<string, unknown>) => ({ user_id: uid, store: 'aiDialogues', key, deleted: false, stamped_at: '2026-12-01T00:00:00.000Z', payload });
    ic.postgres.setRows('local_store_records', [
      row('dlg', { head: true, title: 'MARKER_HEAD', segments: [{ key: 'dlg@seg1' }], updatedAt: 5 }),
      row('dlg@seg1', { messages: '[{"role":"user","content":"MARKER_SEG"}]', updatedAt: 5 }),
      row('old', { manifest: true, totalPages: 2, nonce: 'abcdef12', updatedAt: 5 }),
    ]);
  });
  afterEach(() => { ic.uninstallMocks(); clearSessionKey(); setEncryptionEnabled(uid, false); setProfileLoaded(uid, false); });

  it('head и сегмент шифруются своими полями, манифест не трогается', async () => {
    const progress = await encryptAllExistingNotes(uid);
    expect(progress.errors).toBe(0);
    const byKey = Object.fromEntries(ic.postgres.getRows('local_store_records').map(r => [String(r.key), r.payload as Record<string, unknown>]));
    expect(byKey.dlg!.head).toBe(true);
    expect(byKey.dlg!.segments).toEqual([{ key: 'dlg@seg1' }]);
    expect(String(byKey.dlg!.title)).not.toContain('MARKER_HEAD');
    expect((await maybeDecrypt(byKey.dlg!, ['title'], [])).title).toBe('MARKER_HEAD');
    expect(String(byKey['dlg@seg1']!.messages)).not.toContain('MARKER_SEG');
    expect((await maybeDecrypt(byKey['dlg@seg1']!, ['messages'], [])).messages).toContain('MARKER_SEG');
    expect(byKey.old).toEqual({ manifest: true, totalPages: 2, nonce: 'abcdef12', updatedAt: 5 });
  });
});
