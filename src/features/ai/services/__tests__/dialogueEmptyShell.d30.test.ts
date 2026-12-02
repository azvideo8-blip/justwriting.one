import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import type { AIDialogue } from '../../../../core/storage/localDb';
import { AIDialogueService } from '../AIDialogueService';
import { LocalStoreSyncService } from '../../../../core/services/LocalStoreSyncService';

// 30.11: диалог создаётся пустым до ответа модели. Оболочка уезжала в облако,
// другое устройство забирало её, и cleanupEmpty через 10 минут ставил
// надгробие — оно побеждает при слиянии и стирает диалог, когда телефон
// дошлёт реплики. Теперь оболочка в облако не едет, а уборка пустых — только
// локальная.

vi.mock('../AIService', () => ({ AIService: { chat: vi.fn(), embed: vi.fn() } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../utils/aiDegradationReporter', () => ({ reportAIDegradation: vi.fn() }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() },
}));

const shell = (id: string, updatedAt: number): AIDialogue => ({
  id, title: 'Т', personaId: 'coach', personaName: 'Коуч', personaEmoji: '🎯',
  createdAt: updatedAt, updatedAt, messages: [],
});

beforeEach(async () => {
  vi.clearAllMocks();
  await (await getLocalDb()).clear('aiDialogues');
});

describe('пустой диалог не уходит в облако и не хоронится', () => {
  // Мутация: вернуть безусловный scheduleStoreSync в create → красный.
  it('create без реплик не ставит выгрузку, первая реплика — ставит', async () => {
    const d = await AIDialogueService.create({ title: 'Т', personaId: 'coach', personaName: 'Коуч', personaEmoji: '🎯', messages: [] });
    expect(LocalStoreSyncService.scheduleStoreSync).not.toHaveBeenCalled();
    await AIDialogueService.appendMessage(d.id, 'Вопрос', 'Ответ');
    expect(LocalStoreSyncService.scheduleStoreSync).toHaveBeenCalledWith('aiDialogues', d.id);
  });

  // Мутация: вернуть this.delete(d.id) в cleanupEmpty → красный (надгробие и выгрузка).
  it('cleanupEmpty убирает пустую оболочку только с устройства: без надгробия и облака', async () => {
    const db = await getLocalDb();
    await db.put('aiDialogues', shell('d_from_phone', Date.now() - 60 * 60 * 1000));

    const n = await AIDialogueService.cleanupEmpty();

    expect(n).toBe(1);
    expect(await db.get('aiDialogues', 'd_from_phone'), 'локальная запись осталась').toBeUndefined();
    expect(LocalStoreSyncService.scheduleStoreSync).not.toHaveBeenCalled();
    expect(LocalStoreSyncService.scheduleStoreDelete).not.toHaveBeenCalledWith('aiDialogues', expect.anything(), expect.anything());
  });

  it('свежую пустую и непустую не трогает', async () => {
    const db = await getLocalDb();
    await db.put('aiDialogues', shell('d_fresh', Date.now()));
    await db.put('aiDialogues', { ...shell('d_full', Date.now() - 60 * 60 * 1000), messages: [{ role: 'user', content: 'Есть текст' }] });

    expect(await AIDialogueService.cleanupEmpty()).toBe(0);
    expect(await db.get('aiDialogues', 'd_fresh')).toBeDefined();
    expect(await db.get('aiDialogues', 'd_full')).toBeDefined();
  });
});
