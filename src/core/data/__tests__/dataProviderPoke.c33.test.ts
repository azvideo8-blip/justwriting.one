// 0.11.33: запись в облако через фасад — тычок другим устройствам; чтение и
// черновик — нет. Мутация: убрать notifyWrite из обёртки → красный.
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ notifyWrite: vi.fn(), saveSummary: vi.fn() }));
vi.mock('../providers/index', () => ({
  SupabaseDataProvider: {
    saveSummary: (...a: unknown[]) => h.saveSummary(...a),
    syncPush: async () => [{ ok: true }],
    getSummary: async () => null,
    saveDraft: async () => 1,
    deleteDraft: async () => undefined,
  },
  rowToLocalStoreRecord: () => ({}),
  parseStampedAt: () => undefined,
}));

import { DataProvider, setAfterCloudWrite } from '../index';
setAfterCloudWrite(() => h.notifyWrite());

describe('DataProvider: тычок после записи', () => {
  it('запись тычет и возвращает результат; чтение и черновик — нет', async () => {
    h.saveSummary.mockResolvedValue(undefined);
    await DataProvider.saveSummary('u', 'd', {});
    expect(h.notifyWrite).toHaveBeenCalledTimes(1);
    expect(await DataProvider.syncPush([])).toEqual([{ ok: true }]);
    expect(h.notifyWrite).toHaveBeenCalledTimes(2);
    await DataProvider.getSummary('u', 'd');
    await DataProvider.saveDraft('u', {});
    await DataProvider.deleteDraft('u');
    expect(h.notifyWrite).toHaveBeenCalledTimes(2);
  });

  it('сбой записи — не тычет', async () => {
    h.notifyWrite.mockClear();
    h.saveSummary.mockRejectedValue(new Error('сеть'));
    await expect(DataProvider.saveSummary('u', 'd', {})).rejects.toThrow('сеть');
    expect(h.notifyWrite).not.toHaveBeenCalled();
  });
});
