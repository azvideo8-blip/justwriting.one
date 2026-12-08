// AR-1: строки названных заметок из локальной базы — те же, что даёт полное чтение.
// Мутации: искать только по doc.id → «по uuid и облачному id» красный; в
// loadSessionsByIds ловить сбой чтения документов и вернуть пусто → «сбой — исключение»
// красный («нет ответа» выдан за «заметок нет» — архив снял бы строки).
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getLocalDb, clearAllLocalStores } from '../../storage/localDb';
import { LocalDocumentService } from '../LocalDocumentService';
import { LocalVersionService } from '../LocalVersionService';
import { loadAllSessions, loadSessionsByIds } from '../UnifiedSessionLoader';

const UID = 'guest_ar1_rows';

async function seed(title: string, extra: Record<string, unknown> = {}) {
  const id = await LocalDocumentService.createDocument(UID, { title });
  const at = new Date('2026-12-07T10:00:00Z');
  await LocalVersionService.addVersion(UID, id, {
    content: `MARKER_AR1_${title}`, previousContent: '', wordCount: 2, duration: 60, wpm: 2,
    versionNumber: 1, sessionStartedAt: at, savedAt: at,
  });
  const db = await getLocalDb(UID);
  const doc = await db.get('documents', id);
  await db.put('documents', { ...doc!, totalWords: 2, ...extra });
  return (await db.get('documents', id))!;
}

describe('AR-1: loadSessionsByIds', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); vi.restoreAllMocks(); });

  it('находит по uuid и облачному id; строки как у полного чтения', async () => {
    const a = await seed('A');
    const b = await seed('B', { linkedCloudId: 'cl_b' });
    await seed('C');
    const { rows, matched } = await loadSessionsByIds(UID, null, [a.uuid!, 'cl_b']);
    expect(rows.map(r => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(rows.find(r => r.id === a.id)?.content).toBe('MARKER_AR1_A');
    expect([...matched]).toEqual(expect.arrayContaining([a.id, a.uuid, b.id, 'cl_b']));
    const full = (await loadAllSessions(UID, null, { withContent: true })).sessions;
    for (const r of rows) expect(r).toEqual(full.find(f => f.id === r.id));
  });

  // Ревью 0.11.45: подходы строки не прочитались — «дни неизвестны», как у полного чтения.
  // Мутация: не передавать onDaysUnknown в buildLocalRow — красный.
  it('подходы не прочитались — daysUnknown, а не молча «день заметки»', async () => {
    const a = await seed('A');
    vi.spyOn(LocalVersionService, 'getDocumentSittings').mockRejectedValueOnce(new Error('idb sittings'));
    const { rows, daysUnknown } = await loadSessionsByIds(UID, null, [a.id]);
    expect(rows).toHaveLength(1);
    expect(daysUnknown).toBe(true);
  });

  it('сбой чтения базы — исключение, а не пустой ответ', async () => {
    await seed('A');
    vi.spyOn(LocalDocumentService, 'getDocumentsByOwner').mockRejectedValueOnce(new Error('idb down'));
    await expect(loadSessionsByIds(UID, null, ['x'])).rejects.toThrow('idb down');
  });
});
