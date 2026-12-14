import { describe, it, expect, vi, beforeEach } from 'vitest';

// Аудит 13.12 (правило 5, Н-3): уборка сирот прочитала head без окна, а другой писатель
// тем временем принял это окно (переписал строку — новая серверная отметка) и
// опубликовал head, который его называет. Удаление идёт только той версии строки, что
// видела уборка, — принятое окно остаётся.
// Мутация: удалять по ключам без stamped_at (вернуть безусловный DELETE) → красный.

const UID = 'u-d13';
const HEAD = 'dlg_d13';
const SEG = 'dlg_d13@seg1000-aa';
const OLD = Date.UTC(2026, 11, 13, 4, 0, 0);
const NEW = Date.UTC(2026, 11, 13, 4, 30, 0);
const state = vi.hoisted(() => ({
  rows: [] as Array<{ user_id: string; store: string; key: string; payload: Record<string, unknown>; stamped_at: string }>,
  adoptDuringHeadRead: false,
}));

vi.mock('@/core/supabase/client', () => ({
  getSupabase: () => ({
    from() {
      let op = 'select';
      let key: string | undefined;
      let keys: string[] | undefined;
      let gte: string | undefined;
      let lt: string | undefined;
      const q = {
        select() { return q; },
        eq(column: string, value: unknown) { if (column === 'key') key = String(value); return q; },
        in(column: string, values: string[]) { if (column === 'key') keys = values; return q; },
        gte(_c: string, v: string) { gte = v; return q; },
        lt(_c: string, v: string) { lt = v; return q; },
        maybeSingle() {
          const found = state.rows.find(r => r.key === key);
          const snapshot = found ? structuredClone(found) : null;
          if (state.adoptDuringHeadRead && key === HEAD) {
            state.adoptDuringHeadRead = false;
            // Писатель принял сироту: переписал строку и опубликовал head с ней.
            const seg = state.rows.find(r => r.key === SEG)!;
            seg.stamped_at = new Date(NEW).toISOString();
            state.rows.find(r => r.key === HEAD)!.payload = { head: true, segments: [{ key: SEG }] };
          }
          return Promise.resolve({ data: snapshot, error: null });
        },
        delete() { op = 'delete'; return q; },
        then(resolve: (value: unknown) => void) {
          if (op === 'delete') {
            state.rows = state.rows.filter(r => !((keys ? keys.includes(r.key) : r.key === key)
              && (gte === undefined || r.stamped_at >= gte) && (lt === undefined || r.stamped_at < lt)));
          }
          resolve({ data: [], error: null });
        },
      };
      return q;
    },
  }),
}));

import { LocalStoreSyncService } from '@/core/services/LocalStoreSyncService';

async function cleanup(): Promise<void> {
  const s = LocalStoreSyncService as unknown as {
    deleteSafeOrphanWindows(uid: string, key: string, candidates: string[], segments: Array<{ key: string; stampedAt: number }>): Promise<void>;
  };
  await s.deleteSafeOrphanWindows(UID, HEAD, [SEG], [{ key: SEG, stampedAt: OLD }]);
}

describe('аудит 13.12 Н-3: уборка сирот против писателя, принявшего окно', () => {
  beforeEach(() => {
    state.adoptDuringHeadRead = false;
    state.rows = [
      { user_id: UID, store: 'aiDialogues', key: HEAD, payload: { head: true, segments: [], updatedAt: NEW }, stamped_at: new Date(NEW).toISOString() },
      { user_id: UID, store: 'aiDialogues', key: SEG, payload: { seg: true }, stamped_at: new Date(OLD).toISOString() },
    ];
  });

  it('контроль: сирота старше grace удаляется', async () => {
    await cleanup();
    expect(state.rows.some(r => r.key === SEG)).toBe(false);
  });

  it('окно, принятое писателем после чтения head, остаётся', async () => {
    state.adoptDuringHeadRead = true;
    await cleanup();
    expect(state.rows.some(r => r.key === SEG), 'head называет окно — строка должна жить').toBe(true);
  });
});
