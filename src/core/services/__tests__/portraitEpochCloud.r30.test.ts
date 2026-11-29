// Ревью 0.11.30 (повторное): запись портрета в облако, начатая до уборки, приходила
// после очистки колонки — облако снова держало портрет по скрытой заметке.
// Запись сверяет эпоху прямо перед отправкой. Мутация: снять проверку эпохи — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const h = vi.hoisted(() => ({ updateProfile: vi.fn(async () => undefined), duringEncrypt: null as null | (() => void) }));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../data', async importActual => ({ ...(await importActual<object>()), DataProvider: { updateProfile: h.updateProfile } }));
vi.mock('../../crypto/cryptoHelpers', async importActual => ({
  ...(await importActual<object>()),
  maybeEncrypt: vi.fn(async (payload: Record<string, unknown>) => { h.duringEncrypt?.(); return payload; }),
}));

import { CloudSyncService } from '../CloudSyncService';
import { invalidatePortrait } from '../../ai/portraitEpoch';
import { getLocalDb } from '../../storage/localDb';

beforeEach(async () => {
  vi.clearAllMocks();
  h.duringEncrypt = null;
  const db = await getLocalDb('u-ep');
  await db.put('aiPortrait', { id: 'singleton', portrait: 'MARKER_EP портрет', updatedAt: 1 } as never);
});

describe('очередь портрета и уборка', () => {
  it('уборка прошла между чтением и записью — в облако не пишем', async () => {
    h.duringEncrypt = () => invalidatePortrait();
    await CloudSyncService.syncPortraitToCloud('u-ep');
    expect(h.updateProfile).not.toHaveBeenCalled();
  });

  it('контроль: уборки не было — пишем', async () => {
    await CloudSyncService.syncPortraitToCloud('u-ep');
    expect(h.updateProfile).toHaveBeenCalledTimes(1);
  });
});
