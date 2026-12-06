// MV-6a: забор применил заметки с другого устройства — открытый архив тихо
// перечитывает список.
// Мутации:
//  (1) по событию звать fetchSessions (ставит «читаем») → первый красный: скелет;
//  (2) в catch тихого чтения ставить пустой список → второй красный: сбой ≠ «пусто»;
//  (3) убрать проверку cloudLoadFailed → третий красный: облачные заметки пропали бы;
//  (4) убрать сверку «список не менялся за время чтения» → четвёртый красный: старый
//      снимок откатил бы своё действие;
//  (5) MV-6b: не звать markPulled после тихого чтения → «пришедшее помечено» красный;
//  (6) ревью 0.11.39: не догружать безымянные облачные после тихого чтения →
//      «безымянная облачная не теряет текст» красный.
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
vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({ loadAllSessions, loadSessionContent }));
const updateArchiveField = vi.hoisted(() => vi.fn());
vi.mock('../../services/archiveCrud', async (orig) => ({
  ...(await orig<typeof import('../../services/archiveCrud')>()),
  updateArchiveField,
  pruneExpiredTrash: vi.fn(async (sessions: ArchiveSession[]) => ({ prunedCount: 0, remainingSessions: sessions })),
}));

const UID = 'u_mv6';
const note = (id: string, extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id, userId: UID, content: 'синтетика', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-04T10:00:00Z'), _isLocal: true, ...extra,
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}

async function mounted() {
  loadAllSessions.mockResolvedValueOnce({ sessions: [note('a')], cloudLoadFailed: false });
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

describe('MV-6a: архив тихо перечитывается после забора', () => {
  beforeEach(() => vi.clearAllMocks());

  it('пришло с другого устройства — новая строка в списке, «читаем» не показывалось', async () => {
    const { result, statuses } = await mounted();
    const slow = deferred<{ sessions: ArchiveSession[]; cloudLoadFailed: boolean }>();
    loadAllSessions.mockReturnValueOnce(slow.promise);
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    // Чтение ещё идёт — на экране прежний список, не скелет.
    expect(result.current.listState.status).toBe('data');
    await act(async () => { slow.resolve({ sessions: [note('b'), note('a')], cloudLoadFailed: false }); await slow.promise; });
    await waitFor(() => expect(ids(result)).toEqual(['b', 'a']));
    expect(statuses).not.toContain('loading');
  });

  it('тихое чтение упало — прежний список на месте, без ошибки на экране', async () => {
    const { result } = await mounted();
    loadAllSessions.mockRejectedValueOnce(new Error('idb'));
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(loadAllSessions).toHaveBeenCalledTimes(2);
    expect(ids(result)).toEqual(['a']);
    expect(result.current.listState.status).toBe('data');
  });

  it('облако не ответило — частичный снимок не кладётся поверх полного', async () => {
    const { result } = await mounted();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      loadAllSessions.mockResolvedValueOnce({ sessions: [], cloudLoadFailed: true });
      await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
      expect(loadAllSessions).toHaveBeenCalledTimes(2);
      expect(ids(result)).toEqual(['a']);
      // Н-2: облако ответило позже — повтор приносит пришедшее (забор его больше не назовёт).
      loadAllSessions.mockResolvedValueOnce({ sessions: [note('b'), note('a')], cloudLoadFailed: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(ids(result)).toEqual(['b', 'a']);
    } finally {
      vi.useRealTimers();
    }
  });

  // Ревью 0.11.42: повтор после сбоя облака не переживает смену пользователя.
  // Мутация: снять `alive`/clearTimeout в очистке эффекта — красный (третье чтение).
  it('сменился пользователь — отложенный повтор старого не читает', async () => {
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('a')], cloudLoadFailed: false });
    const first = { uid: UID } as never;
    const { result, rerender } = renderHook(({ u }) => useArchiveSessions(u, UID, k => k), { initialProps: { u: first } });
    await waitFor(() => expect(result.current.listState.status).toBe('data'));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      loadAllSessions.mockResolvedValueOnce({ sessions: [], cloudLoadFailed: true });
      await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
      loadAllSessions.mockResolvedValue({ sessions: [note('a')], cloudLoadFailed: false });
      rerender({ u: { uid: UID } as never }); // новое чтение — уже другой user
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(result.current.listState.status).toBe('data'); // полное чтение нового закончено
      const calls = loadAllSessions.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(loadAllSessions.mock.calls.slice(calls).filter(c => c[1] === first)).toEqual([]);
    } finally {
      vi.useRealTimers();
      loadAllSessions.mockReset();
    }
  });

  it('список поменялся за время чтения (своё действие) — старый снимок его не откатывает', async () => {
    const { result } = await mounted();
    const slow = deferred<{ sessions: ArchiveSession[]; cloudLoadFailed: boolean }>();
    loadAllSessions.mockReturnValueOnce(slow.promise);
    // Н-2: повторное чтение — уже после своей правки.
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('b'), note('a', { title: 'своя правка' })], cloudLoadFailed: false });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    updateArchiveField.mockResolvedValueOnce({ ok: true });
    await act(async () => { await result.current.handleTitleChange(result.current.sessions[0]!, 'своя правка'); });
    expect(result.current.sessions[0]?.title).toBe('своя правка');
    await act(async () => { slow.resolve({ sessions: [note('b'), note('a')], cloudLoadFailed: false }); await slow.promise; });
    expect(result.current.sessions.find(s => s.id === 'a')?.title).toBe('своя правка');
    // Н-2: старый снимок брошен, но пришедшее не потеряно — чтение повторено.
    await waitFor(() => expect(ids(result)).toEqual(['b', 'a']));
    expect(result.current.sessions.find(s => s.id === 'a')?.title).toBe('своя правка');
  });

  it('MV-6b: пришедшее помечено по облачному id, своё старое — нет', async () => {
    const { result } = await mounted();
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('loc_b', { _linkedCloudId: 'cloud_b' }), note('a')], cloudLoadFailed: false });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['cloud_b'] }); });
    await waitFor(() => expect(ids(result)).toEqual(['loc_b', 'a']));
    expect(renderHook(() => usePulledMark('loc_b')).result.current).toBe('glow');
    expect(renderHook(() => usePulledMark('a')).result.current).toBeUndefined();
  });

  it('событие чужого аккаунта — не перечитывает', async () => {
    await mounted();
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: 'u_other', ids: ['b'] }); });
    expect(loadAllSessions).toHaveBeenCalledTimes(1);
  });

  it('безымянная облачная заметка не теряет догруженный текст после тихого чтения', async () => {
    const cloudOnly = () => note('c', { title: '', content: '', _isLocal: false, _hasCloudCopy: true, _contentNotLoaded: true });
    loadAllSessions.mockResolvedValueOnce({ sessions: [cloudOnly()], cloudLoadFailed: false });
    loadSessionContent.mockResolvedValue({ content: 'текст из облака', _contentNotLoaded: false });
    const user = { uid: UID } as never; // один объект: новый на каждом рендере перезапускал бы чтение
    const { result } = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(result.current.sessions[0]?.content).toBe('текст из облака'));
    loadAllSessions.mockResolvedValueOnce({ sessions: [note('b'), cloudOnly()], cloudLoadFailed: false });
    await act(async () => { emitDomainEvent({ type: 'sync.notesPulled', userId: UID, ids: ['b'] }); });
    await waitFor(() => expect(ids(result)).toEqual(['b', 'c']));
    await waitFor(() => expect(result.current.sessions.find(s => s.id === 'c')?.content).toBe('текст из облака'));
  });
});
