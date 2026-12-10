// Дейлик 09.12-2 (Н-2): локальная строка без версий со словами — тот же класс, что Н-1, другой вход.
// Мутация: readLocalContent всегда отдаёт content (без hasVersion) — красные оба входа.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
vi.mock('@/shared/utils/downloadBlob', () => ({ downloadBlob: vi.fn() }));
import { getLocalDb, clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { loadAllSessions, hydrateSessionContent } from '@/core/services/UnifiedSessionLoader';
import { exportAllAsZip } from '@/core/services/ExportAllService';
import { getSessionContent } from '@/core/services/sessionContent';
import type { ArchiveSession, ExportStrings } from '@/shared/types/common';
const UID = 'guest_audit46';
const S: ExportStrings = { date: 'd', words: 'w', time: 't', tags: 'g', untitled: 'u', untitledFilename: 'f' };
describe('local doc, words>0, no versions', () => {
  it('export does not count an empty file as exported', async () => {
    await clearAllLocalStores(UID);
    const id = await LocalDocumentService.createDocument(UID, { title: 'SYNTH' });
    const db = await getLocalDb(UID);
    const doc = (await db.get('documents', id))!;
    await db.put('documents', { ...doc, linkedCloudId: 'c1', totalWords: 50, lastSessionAt: Date.now() });
    const { sessions } = await loadAllSessions(UID, null, { withContent: true });
    const hyd = await hydrateSessionContent(sessions, UID);
    const r = await exportAllAsZip(hyd as ArchiveSession[], S);
    expect(r).toEqual({ exported: 0, skipped: 1 });
  });

  it('тот же случай через догрузку (список без текста)', async () => {
    await clearAllLocalStores(UID);
    const id = await LocalDocumentService.createDocument(UID, { title: 'SYNTH' });
    const db = await getLocalDb(UID);
    const doc = (await db.get('documents', id))!;
    await db.put('documents', { ...doc, linkedCloudId: 'c1', totalWords: 50, lastSessionAt: Date.now() });
    const { sessions } = await loadAllSessions(UID, null, { withContent: false });
    const hyd = await hydrateSessionContent(sessions, UID);
    expect(hyd[0]).toMatchObject({ _contentError: true });
  });

  it('без слов и без версий — пустая заметка, не ошибка', async () => {
    await clearAllLocalStores(UID);
    await LocalDocumentService.createDocument(UID, { title: 'SYNTH' });
    const { sessions } = await loadAllSessions(UID, null, { withContent: true });
    expect(sessions[0]).not.toMatchObject({ _contentError: true });
  });

  it('третий вход — getSessionContent (открыть заметку): ошибка, а не пустой текст', async () => {
    await clearAllLocalStores(UID);
    const id = await LocalDocumentService.createDocument(UID, { title: 'SYNTH' });
    const r = await getSessionContent({ id, _isLocal: true, _contentNotLoaded: true, wordCount: 50 } as never, UID);
    expect(r).toEqual({ ok: false, reason: 'error' });
  });

  // Дейлик 10.12 (выжившая мутация L1): очищенная заметка — версия с '' есть, а totalWords
  // остался прежним (наивысшая отметка) — пустая, не ошибка. Мутация: убрать hasVersion — красный.
  it('очищенная заметка со старым счётом слов — пустая, не ошибка (все три входа)', async () => {
    await clearAllLocalStores(UID);
    const id = await LocalDocumentService.createDocument(UID, { title: 'SYNTH' });
    const db = await getLocalDb(UID);
    const doc = (await db.get('documents', id))!;
    await db.put('documents', { ...doc, totalWords: 50, lastSessionAt: Date.now() });
    await db.put('versions', { id: `${id}_v1`, documentId: id, version: 1, content: '', wordCount: 0, createdAt: Date.now() } as never);
    const full = (await loadAllSessions(UID, null, { withContent: true })).sessions;
    expect(full[0]).not.toMatchObject({ _contentError: true });
    const hyd = await hydrateSessionContent((await loadAllSessions(UID, null, { withContent: false })).sessions, UID);
    expect(hyd[0]).not.toMatchObject({ _contentError: true });
    expect(await getSessionContent({ id, _isLocal: true, _contentNotLoaded: true, wordCount: 50 } as never, UID)).toEqual({ ok: true, content: '' });
  });
});
