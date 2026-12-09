// Дейлик 09.12-3 (Н-3): основной поиск клеил соседние куски через пустую строку — перекрытие
// нарезки шло дважды. Мутация: вернуть parts.join в loadNotes — красный.
import { describe, it, expect, vi } from 'vitest';

const OVERLAP = 'и вот эта фраза стоит ровно на стыке двух кусков заметки, перекрытие';
vi.mock('@/features/ai/utils/retrieval/docSnapshot', () => ({
  loadDocumentSnapshot: async () => new Map([['d1', { id: 'd1', title: 'Синтетика', lastSessionAt: 1 }]]),
  loadAnalysedIds: async () => new Set(['d1']),
}));
vi.mock('@/features/ai/services/AIEmbeddingService', () => ({
  AIEmbeddingService: { get: async () => ({ chunkTexts: [`Начало заметки ${OVERLAP}`, `${OVERLAP} и продолжение мысли.`] }) },
}));

import { loadNotes } from '@/features/ai/utils/retrieval/fusion';

describe('аудит 0.11.47: поиск — куски на стыке без повтора', () => {
  it('перекрытие соседних кусков не повторяется в тексте выдачи', async () => {
    const [n] = await loadNotes(['d1'], new Map([['d1', 1]]), new Map([['d1', 1]]));
    expect(n!.content.split(OVERLAP).length - 1).toBe(1);
  });
});
