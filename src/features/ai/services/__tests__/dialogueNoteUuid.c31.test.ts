// Случай #31 (30.11): разговор начат на телефоне — в нём местный номер заметки
// телефона. На ноутбуке у той же заметки свой номер: разговор открывался без
// заметки, не находился в списке разговоров заметки, не удалялся вместе с ней,
// а грани считали его разговором о скрытой заметке. Теперь разговор несёт uuid
// заметки, общий для устройств, и каждое место находит по нему свою копию.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import type { AIDialogue } from '../../../../core/storage/localDb';
import { AIDialogueService } from '../AIDialogueService';
import { dialogueCitesHidden } from '../../utils/dialogueFacetVisibility';
import { hiddenNoteIdsFromDocs } from '../../utils/hiddenNoteIds';

vi.mock('../AIService', () => ({ AIService: { chat: vi.fn(), embed: vi.fn() } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../utils/aiDegradationReporter', () => ({ reportAIDegradation: vi.fn() }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({
  LocalStoreSyncService: { scheduleStoreSync: vi.fn(), scheduleStoreDelete: vi.fn() },
}));

const UUID = '11111111-2222-4333-8444-555555555555';
const doc = (id: string, over: object = {}) => ({
  id, uuid: UUID, guestId: 'u1', title: 'Аудио', currentVersion: 1, totalWords: 1, totalDuration: 0,
  sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [], ...over,
});
const fromPhone = (over: Partial<AIDialogue> = {}): AIDialogue => ({
  id: 'dlg_phone', title: 'Т', personaId: 'coach', personaName: 'Коуч', personaEmoji: '🎯',
  createdAt: 1, updatedAt: 2, documentId: 'local_phone', documentUuid: UUID,
  messages: [{ role: 'user', content: 'вопрос' }, { role: 'assistant', content: 'ответ' }], ...over,
});

beforeEach(async () => {
  vi.clearAllMocks();
  const db = await getLocalDb();
  await db.clear('aiDialogues');
  await db.clear('documents');
});

describe('случай #31: разговор находит заметку по uuid на другом устройстве', () => {
  // Мутация: не писать documentUuid в setDocumentId → красный.
  it('привязка пишет uuid заметки и дописывает его разговору, связанному раньше без uuid', async () => {
    const db = await getLocalDb();
    await db.put('documents', doc('local_phone') as never);
    await db.put('aiDialogues', fromPhone({ documentUuid: undefined }));
    await AIDialogueService.setDocumentId('dlg_phone', 'local_phone');
    expect((await db.get('aiDialogues', 'dlg_phone'))?.documentUuid).toBe(UUID);
  });

  // Мутация: убрать поиск по uuid в listByDocument / noteIdOf → красный.
  it('на ноутбуке: разговор в списке заметки и открывается с её местным номером', async () => {
    const db = await getLocalDb();
    await db.put('documents', doc('local_laptop') as never);
    await db.put('aiDialogues', fromPhone());
    expect((await AIDialogueService.listByDocument('local_laptop')).map(d => d.id)).toEqual(['dlg_phone']);
    expect(await AIDialogueService.noteIdOf(fromPhone())).toBe('local_laptop');
  });

  // Мутация: проверять только documentId → красный (видимая заметка считалась скрытой).
  it('скрытость для граней — по uuid: видимая заметка — не скрыта, скрытая — скрыта', () => {
    const visible = hiddenNoteIdsFromDocs([doc('local_laptop')] as never);
    expect(dialogueCitesHidden(fromPhone(), visible)).toBe(false);
    const hidden = hiddenNoteIdsFromDocs([doc('local_laptop', { excludedFromAI: true })] as never);
    expect(dialogueCitesHidden(fromPhone(), hidden)).toBe(true);
    // Старый разговор без uuid — как раньше: незнакомый номер = скрыт.
    expect(dialogueCitesHidden(fromPhone({ documentUuid: undefined }), visible)).toBe(true);
  });
});
