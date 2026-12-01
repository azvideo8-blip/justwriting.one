// Случай #31: разговор о заметке, начатый на телефоне, несёт местный номер
// телефона. Удаление заметки на ноутбуке находило разговоры только по своему
// номеру — разговор с телефона оставался жить. Теперь — и по uuid заметки.
// Мутация: убрать поиск по uuid в cascadeDeleteAIDerivatives → красный.
import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('../../data', () => ({ DataProvider: { deleteSummary: vi.fn().mockResolvedValue(undefined), deleteEmbedding: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../../auth', () => ({ getCurrentUser: () => ({ uid: 'u1' }) }));
vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));
vi.mock('../noteDerivativePurge', () => ({ purgeNoteDerivatives: vi.fn().mockResolvedValue({}) }));

import { LocalDocumentService } from '../LocalDocumentService';
import { getLocalDb } from '../../storage/localDb';

const UUID = '11111111-2222-4333-8444-555555555555';

describe('случай #31: удаление заметки уносит разговор с другого устройства', () => {
  it('разговор с чужим местным номером и тем же uuid получает надгробие', async () => {
    const db = await getLocalDb();
    await db.put('aiDialogues', {
      id: 'dlg_phone', title: 'Т', personaId: 'coach', personaName: 'Коуч', personaEmoji: '🎯',
      createdAt: 1, updatedAt: 2, documentId: 'local_phone', documentUuid: UUID,
      messages: [{ role: 'user', content: 'вопрос' }],
    });
    await db.put('aiDialogues', {
      id: 'dlg_other', title: 'Т', personaId: 'coach', personaName: 'Коуч', personaEmoji: '🎯',
      createdAt: 1, updatedAt: 2, documentId: 'local_x', documentUuid: 'другой',
      messages: [{ role: 'user', content: 'вопрос' }],
    });
    await LocalDocumentService.cascadeDeleteAIDerivatives('local_laptop', UUID, 'u1');
    expect((await db.get('aiDialogues', 'dlg_phone'))?.deletedAt).toBeTypeOf('number');
    expect((await db.get('aiDialogues', 'dlg_other'))?.deletedAt).toBeUndefined();
  });
});
