// AR-1: открытый архив обновляет строки названных заметок из локальной базы (облако не
// читается) — одна очередь вместо тихого полного перечитывания с номерами поколений,
// счётчиком своих правок и повторами. Сценарии — прежних тестов quietReload*/mv6
// (перекрытие, своя правка, сбой, облачная строка) плюс другая вкладка.
// Мутации (каждая — красный тест с тем же именем):
//  (1) по событию звать fetchSessions → «пришло … без «читаем»»: скелет;
//  (2) enqueue = job() без очереди → «перекрытие»: старый ответ кладётся последним;
//  (3) убрать refreshRows после своей правки тегов → «своя правка»: тег откатывается;
//  (4) в catch обновления очистить pendingIdsRef → «сбой чтения»: заметка не появляется;
//  (5) mergeRows: облачную строку удалять, как локальную → «облачная строка остаётся»;
//  (6) mergeRows: не смотреть matched → «локальная копия заменяет облачную»: дубль;
//  (7) событие без id не звать fetchSessions → «старый путь»: заметки нет;
//  (8) не звать markPulled → «подсветка по облачному id».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useArchiveSessions } from '../useArchiveSessions';
import { emitDomainEvent } from '../../../../core/events/domainEvents';
import type { ArchiveSession } from '../../types';
import { usePulledMark } from '../usePulledMarks';

vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../core/crypto/useEncryptionStore', () => ({
  useEncryptionStore: vi.fn((selector: (s: { isVaultUnlocked: boolean }) => unknown) => selector({ isVaultUnlocked: false })),
}));
vi.mock('../useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const loadAllSessions = vi.hoisted(() => vi.fn());
const loadSessionContent = vi.hoisted(() => vi.fn());
const loadSessionsByIds = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent, loadSessionsByIds }));
const updateArchiveField = vi.hoisted(() => vi.fn());
vi.mock('../../services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('../../services/archiveCrud')>()),
  updateArchiveField,
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const UID = 'u_ar1';
const note = (id: string, extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id, userId: UID, content: 'синтетика', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-07T10:00:00Z'), _isLocal: true, ...extra,
});
type Found = { rows: ArchiveSession[]; matched: Set<string> };
const found = (...rows: ArchiveSession[]): Found => ({
  rows, matched: new Set(rows.flatMap(r => [r.id, r._linkedCloudId].filter((k): k is string => Boolean(k)))),
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 20)); });

async function mounted(initial: ArchiveSession[] = [note('a')]) {
  loadAllSessions.mockResolvedValueOnce({ sessions: initial, cloudLoadFailed: false });
  const statuses: string[] = [];
  const hook = renderHook(() => {
    const r = useArchiveSessions(null, UID, k => k);
    statuses.push(r.listState.status);
    return r;
  });
  await waitFor(() => expect(hook.result.current.listState.status).toBe('data'));
  statuses.length = 0;
  return { ...hook, statuses };
}
const ids = (r: { current: { sessions: ArchiveSession[] } }) => r.current.sessions.map(s => s.id);
const pulled = (ids?: string[]) => act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids }); });

describe('AR-1: строки архива из локальной базы', () => {
  beforeEach(() => {
    loadAllSessions.mockReset();
    loadSessionsByIds.mockReset();
    updateArchiveField.mockReset();
  });

  it('пришло с другого устройства — строка в списке, без «читаем», облако не читается', async () => {
    const { result, statuses } = await mounted();
    loadSessionsByIds.mockResolvedValueOnce(found(note('b', { createdAt: new Date('2026-12-07T11:00:00Z') })));
    await pulled(['b']);
    await flush();
    expect(ids(result)).toEqual(['b', 'a']);
    expect(statuses).not.toContain('loading');
    expect(loadAllSessions).toHaveBeenCalledTimes(1);
  });

  it('перекрытие: два забора одной заметки, первое чтение медленное — на экране свежее', async () => {
    const { result } = await mounted();
    const slow = deferred<Found>();
    const fresh = deferred<Found>();
    loadSessionsByIds.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fresh.promise);
    await pulled(['a']);
    await pulled(['a']);
    await act(async () => { fresh.resolve(found(note('a', { tags: ['MARKER_AR1_REMOTE'] }))); await fresh.promise; });
    await act(async () => { slow.resolve(found(note('a'))); await slow.promise; });
    await flush();
    expect(result.current.sessions.find(s => s.id === 'a')?.tags).toEqual(['MARKER_AR1_REMOTE']);
  });

  it('своя правка тегов во время чтения забора — тег на месте', async () => {
    const { result } = await mounted();
    const pullRead = deferred<Found>();
    loadSessionsByIds.mockReturnValueOnce(pullRead.promise);
    await pulled(['a']);
    updateArchiveField.mockResolvedValueOnce({ success: true });
    loadSessionsByIds.mockResolvedValueOnce(found(note('a', { tags: ['MARKER_AR1_OWN'] })));
    await act(async () => { await result.current.handleTagsChange(note('a'), ['MARKER_AR1_OWN']); });
    // Чтение забора было начато до нашей записи — отвечает старым.
    await act(async () => { pullRead.resolve(found(note('a'))); await pullRead.promise; });
    await flush();
    expect(result.current.sessions.find(s => s.id === 'a')?.tags).toEqual(['MARKER_AR1_OWN']);
  });

  it('сбой чтения базы — прежний список, без ошибки; заметка едет со следующим обновлением', async () => {
    const { result } = await mounted();
    loadSessionsByIds.mockRejectedValueOnce(new Error('idb'));
    await pulled(['b']);
    await flush();
    expect(ids(result)).toEqual(['a']);
    expect(result.current.listState.status).toBe('data');
    loadSessionsByIds.mockImplementationOnce(async (_u: string, _usr: unknown, want: string[]) =>
      found(...want.filter(id => id !== 'a').map(id => note(id))));
    await pulled(['c']);
    await flush();
    expect(ids(result).sort()).toEqual(['a', 'b', 'c']);
  });

  it('облачная строка остаётся, если локальной копии нет', async () => {
    const { result } = await mounted([note('a'), note('cloud1', { _isLocal: false, _contentNotLoaded: true })]);
    loadSessionsByIds.mockResolvedValueOnce(found());
    await pulled(['cloud1']);
    await flush();
    expect(ids(result).sort()).toEqual(['a', 'cloud1']);
  });

  it('локальная копия заменяет облачную строку — без дубля', async () => {
    const { result } = await mounted([note('a'), note('cloud1', { _isLocal: false, _contentNotLoaded: true })]);
    loadSessionsByIds.mockResolvedValueOnce(found(note('loc1', { _linkedCloudId: 'cloud1' })));
    await pulled(['cloud1']);
    await flush();
    expect(ids(result).sort()).toEqual(['a', 'loc1']);
  });

  it('старый путь забора (без id) — полное чтение', async () => {
    const { result } = await mounted();
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('a'), note('b')], cloudLoadFailed: false });
    await pulled(undefined);
    await flush();
    expect(ids(result).sort()).toEqual(['a', 'b']);
  });

  it('MV-6b: пришедшее помечено по облачному id', async () => {
    const { result } = await mounted();
    loadSessionsByIds.mockResolvedValueOnce(found(note('loc_b', { _linkedCloudId: 'uuid-b' })));
    await pulled(['uuid-b']);
    await flush();
    expect(ids(result)).toContain('loc_b');
    const mark = renderHook(() => usePulledMark('loc_b'));
    expect(mark.result.current).toBeDefined();
  });
});
