// MV-6b: свет пришедшего с другого устройства.
// Мутации:
//  (1) не снимать пометку (убрать setTimeout в markPulled) → «через 1.5 с снята» красный;
//  (2) убрать порог пачки → «пачка из шести — без света» красный;
//  (3) убрать «первый забор на пустом устройстве» → его тест красный;
//  (4) не сопоставлять по linkedCloudId → «пришедшая заметка находится по облачному id» красный;
//  (5) светить и при «уменьшить движение» → «вместо света — слово» красный.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { PulledGlow, PulledWord } from '../PulledMark';
import { markPulled, pickPulledRows } from '../../hooks/usePulledMarks';
import type { ArchiveSession } from '../../types';

const note = (id: string, extra: Partial<ArchiveSession> = {}): ArchiveSession => ({
  id, userId: 'u_mv6b', content: 'синтетика', duration: 1, wordCount: 1, charCount: 9, wpm: 1,
  title: id, tags: [], createdAt: new Date('2026-12-04T10:00:00Z'), _isLocal: true, ...extra,
});
let reduce = false;
const t = (k: string) => k;

describe('MV-6b: какие строки светить', () => {
  const before = [note('old')];

  it('пришедшая заметка находится по облачному id; открытая сейчас — не светится', () => {
    const fresh = [note('loc_b', { _linkedCloudId: 'cloud_b' }), note('loc_c', { _linkedCloudId: 'cloud_c' }), note('old')];
    expect(pickPulledRows(['cloud_b', 'cloud_c'], before, fresh, ['loc_c', null])).toEqual(['loc_b']);
  });

  it('пачка из шести — без света (список тихо обновится)', () => {
    const fresh = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => note(id));
    expect(pickPulledRows(['a', 'b', 'c', 'd', 'e'], before, fresh, [])).toHaveLength(5);
    expect(pickPulledRows(['a', 'b', 'c', 'd', 'e', 'f'], before, fresh, [])).toEqual([]);
  });

  it('первый забор на пустом устройстве и забор без id (старый путь) — без света', () => {
    expect(pickPulledRows(['a'], [], [note('a')], [])).toEqual([]);
    expect(pickPulledRows(undefined, before, [note('a')], [])).toEqual([]);
  });

  it('ушедшая в корзину на другом устройстве — не светится', () => {
    expect(pickPulledRows(['a'], before, [note('a', { trashedAt: 1 })], [])).toEqual([]);
  });
});

describe('MV-6b: пометка живёт недолго', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reduce = false;
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion') }));
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('видимая строка светится, через 1.5 с пометка снята (Virtuoso не зажжёт свет заново)', () => {
    render(<><PulledGlow id="row_1" /><PulledWord id="row_1" t={t} /></>);
    expect(screen.queryByTestId('pulled-glow')).toBeNull();
    act(() => { markPulled(['row_1']); });
    expect(screen.getByTestId('pulled-glow')).toBeTruthy();
    expect(screen.queryByTestId('pulled-word')).toBeNull();
    act(() => { vi.advanceTimersByTime(1500); });
    expect(screen.queryByTestId('pulled-glow')).toBeNull();
  });

  it('«уменьшить движение» — вместо света слово «обновлено» на 4 с', () => {
    reduce = true;
    render(<><PulledGlow id="row_2" /><PulledWord id="row_2" t={t} /></>);
    act(() => { markPulled(['row_2']); });
    expect(screen.queryByTestId('pulled-glow')).toBeNull();
    expect(screen.getByTestId('pulled-word').textContent).toBe('archive_row_updated');
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByTestId('pulled-word')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByTestId('pulled-word')).toBeNull();
  });
});
