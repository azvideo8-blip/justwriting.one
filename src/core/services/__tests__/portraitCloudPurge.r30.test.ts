// Ревью 0.11.30: уборка после скрытия заметки стирала портрет только на устройстве —
// облачная колонка users.ai_portrait оставалась, и getPortrait брал её, когда своего
// портрета нет: вывод по скрытой заметке возвращался в ход чата.
// Мутация: снять очистку облачной колонки — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const h = vi.hoisted(() => ({ updateProfile: vi.fn(async () => undefined) }));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u-r30' }) }));
vi.mock('../../data', () => ({ DataProvider: { updateProfile: h.updateProfile } }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { purgeNoteDerivatives } from '../noteDerivativePurge';
import { getLocalDb } from '../../storage/localDb';

beforeEach(async () => {
  vi.clearAllMocks();
  const db = await getLocalDb('u-r30');
  for (const s of ['documents', 'aiSummaries', 'aiTimeline', 'aiMonthlyDigest', 'aiPortrait', 'aiProfileFacets'] as const) await db.clear(s);
  await db.put('aiPortrait', { id: 'singleton', portrait: 'MARKER_R30 портрет', updatedAt: 1 } as never);
});

describe('уборка портрета — и в облаке', () => {
  it('заметка с производными скрыта — облачная колонка портрета очищена', async () => {
    const res = await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true });
    expect(res.portraitFailed).toBe(false);
    expect(h.updateProfile).toHaveBeenCalledWith('u-r30', { aiPortrait: null });
  });

  // Проверка безопасности: облако — последним; его отказ не оставляет локальную копию,
  // которую ход чата взял бы из localStorage. Мутация: облако до локальной уборки — красный.
  it('облако не ответило — портрет в повтор, а локальная копия всё равно убрана', async () => {
    localStorage.setItem('ai_user_portrait_u-r30', 'MARKER_R30 копия');
    h.updateProfile.mockRejectedValueOnce(new Error('сеть'));
    const res = await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true });
    expect(res.portraitFailed).toBe(true);
    expect(localStorage.getItem('ai_user_portrait_u-r30')).toBeNull();
  });

  it('гость — облака нет, вызова нет', async () => {
    await purgeNoteDerivatives('doc_r30', 'guest_x', { assumeDerivatives: true });
    expect(h.updateProfile).not.toHaveBeenCalled();
  });
});

// Ревью 0.11.30 (повторное): повтор после отказа облака не стирает портрет, собранный
// заново. Мутация: снять проверку regenerated — красный.
describe('повтор уборки и новый портрет', () => {
  it('портрет собран заново на этом устройстве до повтора — повтор его не трогает', async () => {
    const db = await getLocalDb('u-r30');
    await db.put('aiPortrait', { id: 'singleton', portrait: 'новый портрет без скрытой', updatedAt: 2000 } as never);
    localStorage.setItem('ai_user_portrait_built_u-r30', '2000'); // EC-12: «собран здесь»
    const res = await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true, only: { portrait: true }, portraitSince: 1000 });
    expect(res.portraitFailed).toBe(false);
    expect(h.updateProfile).not.toHaveBeenCalled();
    expect((await db.get('aiPortrait', 'singleton'))?.portrait).toBe('новый портрет без скрытой');
  });

  // EC-12 (исследование 03.12, Г-3): портрет приехал с другого устройства — его отметка
  // по чужим часам; «новее заявки» здесь не значит «собран без скрытой». Убирается.
  // Мутация: вернуть сравнение stored.updatedAt > portraitSince без отметки «собран здесь» — красный.
  it('портрет с другого устройства с отметкой «новее» — всё равно убирается', async () => {
    localStorage.removeItem('ai_user_portrait_built_u-r30');
    const db = await getLocalDb('u-r30');
    await db.put('aiPortrait', { id: 'singleton', portrait: 'чужой портрет со скрытой', updatedAt: 9_999_999 } as never);
    await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true, only: { portrait: true }, portraitSince: 1000 });
    expect(await db.get('aiPortrait', 'singleton')).toBeUndefined();
  });

  // Проверка безопасности: дайджест или грани ещё ждали повтора — новый портрет мог
  // собраться из них. Мутация: не смотреть на остальные части — красный.
  it('новый портрет, но дайджест ещё ждал повтора — портрет убирается', async () => {
    const db = await getLocalDb('u-r30');
    await db.put('aiPortrait', { id: 'singleton', portrait: 'собран при неубранном дайджесте', updatedAt: 2000 } as never);
    await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true, only: { portrait: true, digest: true }, portraitSince: 1000 });
    expect(await db.get('aiPortrait', 'singleton')).toBeUndefined();
    expect(h.updateProfile).toHaveBeenCalledWith('u-r30', { aiPortrait: null });
  });

  it('старый портрет (уборка не удалась локально) — повтор его убирает', async () => {
    const res = await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true, only: { portrait: true }, portraitSince: 1000 });
    expect(res.portraitFailed).toBe(false);
    expect(await (await getLocalDb('u-r30')).get('aiPortrait', 'singleton')).toBeUndefined();
    expect(h.updateProfile).toHaveBeenCalledWith('u-r30', { aiPortrait: null });
  });

  it('портрета нет (не собран) — повтор дочищает облако', async () => {
    const db = await getLocalDb('u-r30');
    await db.delete('aiPortrait', 'singleton');
    await purgeNoteDerivatives('doc_r30', 'u-r30', { assumeDerivatives: true, only: { portrait: true } });
    expect(h.updateProfile).toHaveBeenCalledWith('u-r30', { aiPortrait: null });
  });
});
