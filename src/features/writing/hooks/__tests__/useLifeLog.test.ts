// WD-1: журнал читает `loadAllSessions` (склейку, облако и подходы держат тесты загрузчика и
// ворота d06/wd1). Здесь — как хук переводит ответ загрузчика: «нет ответа» ≠ «пусто».
// Мутации: (1) `known: true` всегда — красные «облако»/«подходы»; (2) в catch пустой
// список без «неизвестно» — красный «загрузчик бросил»; (3) на перечитку `known: false` —
// красный «перечитка».
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useLifeLog } from '../useLifeLog';
import { emitDomainEvent } from '../../../../core/events/domainEvents';
import type { Session } from '../../../../types';

const loadAllSessions = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/services/UnifiedSessionLoader', () => ({ loadAllSessions }));
const stableT = (key: string) => key;
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: stableT, language: 'ru', setLanguage: () => {}, tp: (key: string) => key }),
}));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

const row = (id: string): Session => ({ id, userId: 'user_1', content: '', createdAt: new Date(), sessionStartTime: Date.now(), duration: 60, wordCount: 3, charCount: 0, wpm: 0, _isLocal: true } as Session);
const answer = (sessions: Session[], o: { cloudLoadFailed?: boolean; daysUnknown?: boolean } = {}) =>
  ({ sessions, cloudLoadFailed: o.cloudLoadFailed ?? false, daysUnknown: o.daysUnknown ?? false });

async function mounted() {
  const hook = renderHook(() => useLifeLog('user_1', false));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook.result;
}

describe('useLifeLog — unknown is not empty', () => {
  beforeEach(() => { loadAllSessions.mockReset(); });

  it('облако не ответило — заметки видны, дни письма неизвестны', async () => {
    loadAllSessions.mockResolvedValue(answer([row('cloud_ok')], { cloudLoadFailed: true }));
    const r = await mounted();
    expect(r.current.cloudUnknown).toBe(true);
    expect(r.current.sessionGroups.flatMap(g => g.sessions).map(s => s.id)).toEqual(['cloud_ok']);
    expect(r.current.writingDays).toBeNull();
    expect(r.current.summary).toBeNull();
  });

  it('облако пусто по-настоящему — нули это нули', async () => {
    loadAllSessions.mockResolvedValue(answer([]));
    const r = await mounted();
    expect(r.current.cloudUnknown).toBe(false);
    expect(r.current.writingDays).toEqual([]);
    expect(r.current.summary).toEqual({ totalWords: 0, totalMinutes: 0 });
  });

  it('подходы не прочитались — заметка видна, дни неизвестны, облако не обвиняется', async () => {
    loadAllSessions.mockResolvedValue(answer([row('l1')], { daysUnknown: true }));
    const r = await mounted();
    expect(r.current.sessionGroups.flatMap(g => g.sessions)).toHaveLength(1);
    expect(r.current.writingDays).toBeNull();
    expect(r.current.daysUnknown).toBe(true);
    expect(r.current.cloudUnknown).toBe(false);
  });

  it('загрузчик бросил — «неизвестно», а не «записей нет»', async () => {
    loadAllSessions.mockRejectedValue(new Error('idb'));
    const r = await mounted();
    expect(r.current.writingDays).toBeNull();
    expect(r.current.cloudUnknown).toBe(true);
    expect(r.current.daysUnknown).toBe(true);
  });

  it('перечитка после сохранения — прежние числа держатся до ответа', async () => {
    loadAllSessions.mockResolvedValueOnce(answer([row('a')]));
    const r = await mounted();
    loadAllSessions.mockReturnValueOnce(new Promise(() => {}));
    act(() => emitDomainEvent({ type: 'note.saved', userId: 'user_1' }));
    await waitFor(() => expect(r.current.loading).toBe(true));
    expect(r.current.writingDays?.map(s => s.id)).toEqual(['a']);
  });
});
