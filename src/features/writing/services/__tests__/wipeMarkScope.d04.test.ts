/**
 * Дейлик 04.12 Н-1, Н-2: метка «идёт выход со стиранием» называет аккаунт.
 * Н-1: общая метка минуту отсекала черновик любого следующего человека браузера —
 * гостя, севшего писать после чужого стирания, и вкладки другого аккаунта.
 * Н-2: подметание аккаунта снимало метку, поставленную ДО стирания, — соседняя
 * вкладка того же аккаунта писала черновик в стёртую базу до конца выхода.
 * Мутации: общий ключ без uid → красные «другой аккаунт» и «новый гость»;
 * снять пропуск метки в clearAccountScopedStorage → красный Н-2.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { applyWrite, bumpDraftGeneration, clearEditorTextOwner, getDraftGeneration } from '../draftWriter';
import { skipFlushOnAccountReload } from '../../../../core/auth/accountReload';
import { signOutWipeMarkFresh } from '../../../../core/auth/signOutWipeMark';
import { clearAccountScopedStorage } from '../../../auth/services/accountScopedKeys';
import { getOrCreateGuestId } from '../../../../shared/utils/guestId';

vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

const write = (uid: string, text: string) => {
  bumpDraftGeneration(uid);
  return applyWrite({ content: text, owner: uid, updatedAt: Date.now() }, 'edit', { uid, epoch: getDraftGeneration(uid) });
};

describe('Н-1/Н-2: метка стирания — только про стираемый аккаунт', () => {
  beforeEach(() => {
    skipFlushOnAccountReload(false, null);
    localStorage.clear();
    sessionStorage.clear();
    clearEditorTextOwner();
  });

  it('стирание A не отсекает черновик другого аккаунта этого браузера', async () => {
    skipFlushOnAccountReload(true, 'u_A');
    expect(await write('u_B', 'MARKER_D04_текст_B'), 'запись B отклонена меткой A').toBe('written');
    expect(await write('u_A', 'MARKER_D04_текст_A'), 'КОНТРОЛЬ: сам A после стирания не пишет').toBe('stale-epoch');
  });

  it('гость: прежний гость стирается вместе с аккаунтом, новый — пишет', async () => {
    localStorage.setItem('jw_guest_id', 'guest_old');
    skipFlushOnAccountReload(true, 'u_A');
    expect(await write('guest_old', 'MARKER_D04_гость_до'), 'гостевые строки стёрты с аккаунтом — запись вернула бы их').toBe('stale-epoch');
    expect(await write('guest_new', 'MARKER_D04_гость_после'), 'новый гость минуту пишет впустую').toBe('written');
  });

  it('ревью 0.11.37: соседняя вкладка, бывшая гостевой, не поднимает стёртого гостя из sessionStorage', async () => {
    localStorage.setItem('jw_guest_id', 'guest_old');
    sessionStorage.setItem('jw_guest_id', 'guest_old'); // соседняя вкладка; вкладка выхода чистит только свой sessionStorage
    skipFlushOnAccountReload(true, 'u_A');
    clearAccountScopedStorage('u_A');
    const id = getOrCreateGuestId();
    expect(id, 'новый гость унаследовал стёртый id').not.toBe('guest_old');
    expect(await write(id, 'MARKER_D04_гость_вкладки'), 'черновик нового гостя минуту не пишется').toBe('written');
  });

  it('Н-2: подметание аккаунта не снимает метку, поставленную до стирания', () => {
    skipFlushOnAccountReload(true, 'u_A');
    clearAccountScopedStorage('u_A');
    expect(signOutWipeMarkFresh('u_A'), 'в окне до конца выхода соседняя вкладка пишет в стёртую базу').toBe(true);
  });
});
