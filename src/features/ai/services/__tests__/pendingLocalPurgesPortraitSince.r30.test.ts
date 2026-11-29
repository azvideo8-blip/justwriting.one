// Ревью 0.11.30: проход 1 не убрал дайджест и портрет; человек собрал портрет заново,
// пока дайджест скрытой заметки ещё лежал; проход 2 дочистил дайджест, портрет не убрался.
// Проход 3 (только портрет) не должен считать тот портрет «собранным после уборки».
// Мутация: не двигать portraitSince при дочистке дайджеста — красный.
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ purge: vi.fn() }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/services/noteDerivativePurge', () => ({ purgeNoteDerivatives: h.purge }));
vi.mock('../../../../core/storage/localDb', () => ({ getLocalDb: async () => ({ getAll: async () => [] }) }));

import { persistPendingLocalPurge, readPendingLocalPurges, retryPendingLocalPurges } from '../pendingLocalPurges';

const UID = 'u_r30_since';

describe('повтор уборки: отметка чистоты портрета двигается за дайджестом', () => {
  it('дайджест дочищен, портрет нет — portraitSince сдвинут на время прохода', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    persistPendingLocalPurge(UID, 'doc_1', { digestFailed: true, facetsFailed: false, portraitFailed: true, hadDerivatives: true } as never);
    expect(readPendingLocalPurges(UID)?.[0]?.portraitSince).toBe(1_000);

    vi.setSystemTime(5_000);
    h.purge.mockResolvedValueOnce({ digestFailed: false, facetsFailed: false, portraitFailed: true });
    await retryPendingLocalPurges(UID);
    const row = readPendingLocalPurges(UID)?.[0];
    expect(row?.digest).toBe(false);
    expect(row?.portraitSince).toBe(5_000);

    // Следующий проход — только портрет, с новой отметкой.
    h.purge.mockResolvedValueOnce({ digestFailed: false, facetsFailed: false, portraitFailed: false });
    await retryPendingLocalPurges(UID);
    expect(h.purge).toHaveBeenLastCalledWith('doc_1', UID, expect.objectContaining({ portraitSince: 5_000 }));
    vi.useRealTimers();
  });
});
