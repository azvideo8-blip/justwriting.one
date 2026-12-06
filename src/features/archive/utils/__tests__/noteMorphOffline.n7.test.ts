// Аудит 06.12 (0.11.40): флаг note_morph читается на каждом входе в архив у всех,
// не только у владельца. Без сети сбой чтения не кэшируется и каждый раз пишет в
// журнал предупреждение «Нет связи с сервером…» про чисто визуальный флаг.
// Край мокается: только getSupabase().rpc. Повтор запроса при сбое — правило
// syncFlags (сбой не кэшируется), поэтому проверяется только журнал.
// Мутация: вернуть журнал (action вместо null в noteMorphEnabled) — красный.
import { describe, it, expect, vi } from 'vitest';

const rpc = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
vi.mock('../../../../core/supabase/client', () => ({ getSupabase: () => ({ rpc }) }));

import { noteMorphEnabled } from '../noteMorph';
import { useActivityLogStore } from '../../../../shared/activity/useActivityLogStore';

describe('note_morph без сети', () => {
  it('сбой чтения визуального флага не пишет в журнал', async () => {
    useActivityLogStore.getState().clearLog();
    expect(await noteMorphEnabled('u-synthetic')).toBe(false); // безопасно: выключено
    expect(await noteMorphEnabled('u-synthetic')).toBe(false); // второй вход в архив
    const warn = useActivityLogStore.getState().entries.filter(e => e.level === 'warning' || e.level === 'error');
    expect(warn.map(e => `${e.source}: ${e.message} x${e.count}`)).toEqual([]);
  });
});
