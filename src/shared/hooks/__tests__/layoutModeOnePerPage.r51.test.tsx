// Ревью 0.11.51 (M1): макет без ручного выбора — один на загрузку страницы. Поворот планшета
// (ширина 820 → 1180) не должен дать оболочке телефонный макет, а профилю — десктопный.
// Мутация: убрать `??=` (считать по ширине при каждом появлении) — красный.
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLayoutMode, resetLayoutDefaultForTests } from '../useLayoutMode';

const setWidth = (w: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w });

describe('useLayoutMode: одно автоопределение на страницу', () => {
  beforeEach(() => { localStorage.clear(); resetLayoutDefaultForTests(); });
  it('компонент, появившийся после поворота, видит тот же макет, что оболочка', () => {
    setWidth(390);
    const shell = renderHook(() => useLayoutMode().layoutMode);
    setWidth(1180);
    const later = renderHook(() => useLayoutMode().layoutMode);
    expect(shell.result.current).toBe('mobile');
    expect(later.result.current).toBe('mobile');
  });
});
