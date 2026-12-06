// П-5: вторая постановка метки стирания (AuthService.ts:196) метит гостя G2,
// созданного в окне между подметанием (:124) и :196 (соседняя вкладка смонтировала
// страницу с useUserId → getOrCreateGuestId). После перезагрузки G2 — гость этого
// браузера, и его черновик до минуты не пишется (draftWriter.ts:323).
// Мутация: перечитывать гостя при каждой постановке (снять markedGuest) — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const USER = 'u_p5_signout';
const G1 = 'guest_marker_p5_g1';

vi.mock('../index', () => ({
  getCurrentUser: () => ({ uid: USER, email: 'someone@example.com' }),
  getCurrentUserId: () => USER,
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOutUser: vi.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: vi.fn(),
  reauthenticate: vi.fn(async () => {}),
}));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('П-5: гость, созданный во время выхода со стиранием', () => {
  it('новый гость G2 не должен получить метку стирания', async () => {
    localStorage.setItem('jw_guest_id', G1);
    sessionStorage.setItem('jw_guest_id', G1); // вкладка-сосед знала G1

    const { AuthService } = await import('../../../features/auth/services/AuthService');
    const { getOrCreateGuestId } = await import('../../../shared/utils/guestId');
    const { signOutWipeMarkFresh } = await import('../signOutWipeMark');
    const { applyWrite } = await import('../../../features/writing/services/draftWriter');

    const p = AuthService.signOut({ clearLocalData: true, force: true });
    // окно: подметание уже убрало jw_guest_id, выход ещё идёт (await clearDeviceKey)
    let g2: string | null = null;
    for (let i = 0; i < 500 && !g2; i++) {
      await new Promise(r => setTimeout(r, 0));
      if (localStorage.getItem('jw_guest_id') === null) g2 = getOrCreateGuestId(); // монтирование useUserId
    }
    await p;

    expect(g2, 'окно не поймано').toMatch(/^guest_/);
    expect(g2).not.toBe(G1);
    expect(localStorage.getItem('jw_guest_id')).toBe(g2); // он и будет гостем после перезагрузки
    expect(signOutWipeMarkFresh(G1)).toBe(true); // стёртый — помечен, верно
    const out = await applyWrite(
      { userId: g2!, owner: g2!, content: 'MARKER_P5_NEXT_PERSON', title: '', updatedAt: Date.now() } as never,
      'edit',
      { uid: g2!, target: 'copy' },
    );
    expect(signOutWipeMarkFresh(g2), 'новый гость G2 помечен как стираемый').toBe(false);
    expect(out).toBe('written');
  });
});
