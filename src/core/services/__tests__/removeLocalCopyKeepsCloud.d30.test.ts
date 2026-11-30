// Дейлик 30.11 (Н-2): «Убрать локальную копию» (и откат скачивания) — облачная копия
// остаётся, а уборка обнуляла облачный портрет аккаунта, ставила в облачное удаление
// хронологию/дайджест и надгробия разговорам заметки. Настоящие LocalDocumentService
// и noteDerivativePurge поверх fake-indexeddb; подменён край облака и журнал ИИ-синка.
// Мутация: убрать ветку «облако остаётся» в deleteDocument — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

const h = vi.hoisted(() => ({
  updateProfile: vi.fn(async () => undefined),
  scheduleStoreDelete: vi.fn(),
  scheduleStoreSync: vi.fn(),
}));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u_n2' }) }));
vi.mock('../../data', () => ({ DataProvider: { updateProfile: h.updateProfile, deleteSummary: vi.fn(async () => undefined), deleteEmbedding: vi.fn(async () => undefined) } }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: h.scheduleStoreDelete, scheduleStoreSync: h.scheduleStoreSync } }));

import { LocalDocumentService } from '../LocalDocumentService';
import { getLocalDb } from '../../storage/localDb';

const U = 'u_n2';
const ID = 'loc_n2';

beforeEach(async () => {
  vi.clearAllMocks();
  const db = await getLocalDb(U);
  for (const s of ['documents', 'versions', 'syncQueue', 'aiSummaries', 'aiTimeline', 'aiPortrait', 'aiDialogues'] as const) await db.clear(s);
  await db.put('documents', { id: ID, uuid: 'cloud-uuid-n2', guestId: U, title: 't', linkedCloudId: 'cloud-uuid-n2', currentVersion: 1, totalWords: 1, totalDuration: 0, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [] } as never);
  await db.put('aiSummaries', { documentId: ID, summary: 's', tone: '', frequentWords: [], insights: [], themes: [], extractedFacts: [], processedAt: 1 } as never);
  await db.put('aiPortrait', { id: 'singleton', portrait: 'MARKER_N2 портрет', updatedAt: 1 } as never);
  await db.put('aiDialogues', { id: 'dlg_n2', documentId: ID, title: 'd', messages: [], createdAt: 1, updatedAt: 1 } as never);
});

describe('Н-2: облачная копия остаётся — облако и общие данные не трогаются', () => {
  it('убрать локальную копию: портрет, журнал облачных удалений и разговоры целы', async () => {
    expect(await LocalDocumentService.deleteDocument(ID, U)).toBe(true);
    const db = await getLocalDb(U);
    expect(h.updateProfile).not.toHaveBeenCalled();
    expect(h.scheduleStoreDelete).not.toHaveBeenCalled();
    expect(h.scheduleStoreSync).not.toHaveBeenCalled();
    expect((await db.get('aiPortrait', 'singleton'))?.portrait).toContain('MARKER_N2');
    expect((await db.get('aiDialogues', 'dlg_n2')) as { deletedAt?: number } | undefined).not.toHaveProperty('deletedAt');
    // Локальная сводка самой заметки убрана — заметки на устройстве больше нет.
    expect(await db.get('aiSummaries', ID)).toBeUndefined();
  });

  it('КОНТРОЛЬ: удаление заметки целиком — общая уборка идёт (портрет и облако)', async () => {
    await LocalDocumentService.deleteDocument(ID, U, { remove: true, cloudId: 'cloud-uuid-n2' });
    expect(h.updateProfile).toHaveBeenCalledWith(U, { aiPortrait: null });
    expect(h.scheduleStoreDelete).toHaveBeenCalled();
  });
});
