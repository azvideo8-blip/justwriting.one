// UX-6: «видит N из M» — разобранные среди доступных ИИ; скрытые и корзина вне счёта;
// сбой чтения — null, а не «0 из 0». Мутации: считать скрытые в total → первый красный;
// вернуть {analysed:0,total:0} при сбое → второй красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getLocalDb } from '../../../../core/storage/localDb';
import { loadAnalysisCoverage } from '../analysisCoverage';

const doc = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, content: 'тело', lastSessionAt: 1, ...extra });

describe('loadAnalysisCoverage (UX-6)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    const db = await getLocalDb();
    await db.clear('documents');
    await db.clear('aiSummaries');
  });

  it('считает разобранные среди видимых; скрытые и корзина вне счёта', async () => {
    const db = await getLocalDb();
    for (const d of [doc('a'), doc('b'), doc('c'), doc('hidden', { excludedFromAI: true }), doc('trash', { trashedAt: 5 })]) await db.put('documents', d as never);
    await db.put('aiSummaries', { documentId: 'a', summary: 'с', processedAt: 1 } as never);
    await db.put('aiSummaries', { documentId: 'hidden', summary: 'с', processedAt: 1 } as never);
    expect(await loadAnalysisCoverage()).toEqual({ analysed: 1, total: 3 });
  });

  it('сбой чтения — null, не «0 из 0»', async () => {
    const storage = await import('../../../../core/storage/localDb');
    vi.spyOn(storage, 'getLocalDb').mockRejectedValue(new Error('idb'));
    expect(await loadAnalysisCoverage()).toBeNull();
  });
});
