// EC-11 (владелец 03.12): разговор о скрытой от ИИ заметке — память из реплик человека
// не извлекается. Итог и выводы такого разговора не строились (M-2), а память уходила
// модели и потом жила в других разговорах. Мутация: снять проверку topicHidden в
// extractFromDialogue — красный.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getLocalDb } from '../../../../core/storage/localDb';

const extractChatMemory = vi.fn().mockResolvedValue({ ok: true, memories: [] });
vi.mock('../AIService', () => ({ AIService: { extractChatMemory: (...a: unknown[]) => extractChatMemory(...a) } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../utils/aiDegradationReporter', () => ({ reportAIDegradation: vi.fn() }));

import { AIChatMemoryService } from '../AIChatMemoryService';

const TURNS = [
  { role: 'user', content: 'про эту запись: я всё ещё злюсь на сестру' },
  { role: 'assistant', content: 'понимаю' },
  { role: 'user', content: 'и не знаю, звонить ли ей на праздники' },
];

async function seed(hidden: boolean) {
  const db = await getLocalDb();
  await db.clear('documents');
  await db.clear('aiDialogues');
  await db.put('documents', { id: 'n_ec11', uuid: 'n_ec11-u', title: 't', content: 'синтетика', updatedAt: 1, ...(hidden ? { excludedFromAI: true } : {}) } as never);
  await db.put('aiDialogues', { id: 'd_ec11', title: 't', personaId: 'coach', personaName: 'К', personaEmoji: '*', createdAt: 1, updatedAt: 1, documentId: 'n_ec11', documentUuid: 'n_ec11-u', messages: [] } as never);
}

describe('EC-11: память из разговора о скрытой заметке', () => {
  beforeEach(() => extractChatMemory.mockClear());

  it('тема скрыта — извлечения нет', async () => {
    await seed(true);
    await AIChatMemoryService.extractFromDialogue('d_ec11', TURNS);
    expect(extractChatMemory).not.toHaveBeenCalled();
  });

  it('КОНТРОЛЬ: тема видима — извлечение идёт', async () => {
    await seed(false);
    await AIChatMemoryService.extractFromDialogue('d_ec11', TURNS);
    expect(extractChatMemory).toHaveBeenCalledTimes(1);
  });
});
