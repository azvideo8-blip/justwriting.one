// Дейлик 03.12 Н-1: повтор упавшего вызова в пересказе граней нёс выдержки,
// собранные до первого запроса, — заметку, скрытую пока он шёл, модель получала
// второй раз. Теперь перед повтором видимость перечитывается.
// Мутация: в AIProfileFacetSummarizer вернуть повтор без retryStillVisible
// (в любом из двух проходов) — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const facets = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
const visible = vi.hoisted(() => ({ keys: new Set(['n1']) }));
const db = { getAll: vi.fn(async () => facets.rows) };
vi.mock('../../../../core/storage/localDb', () => ({ getLocalDb: async () => db }));
vi.mock('../../../../core/services/facetLock', () => ({
  writeFacetStore: async <T>(fn: (store: { put: (f: unknown) => Promise<void> }) => Promise<T>) => fn({ put: async () => {} }),
}));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreSync: vi.fn() } }));
vi.mock('../../utils/retrieval/docSnapshot', () => ({ loadVisibleNoteKeys: async () => new Set(visible.keys) }));
vi.mock('../AIEmbeddingService', () => ({ AIEmbeddingService: { getAll: async () => [{ documentId: 'n1', chunkTexts: ['МАРКЕР_синтетика'] }] } }));
vi.mock('../AIBackgroundBudget', () => ({ AIBackgroundBudget: { canSpend: () => true, spend: vi.fn() } }));
const summarizeFacet = vi.hoisted(() => vi.fn());
vi.mock('../AIService', () => ({ AIService: { summarizeFacet } }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { AIProfileFacetSummarizer } from '../AIProfileFacetSummarizer';

/** Первый запрос падает, а пока он шёл, человек скрыл заметку n1. */
function hideDuringFirstCall() {
  let n = 0;
  summarizeFacet.mockImplementation(async () => {
    n++;
    if (n === 1) { visible.keys = new Set(); return { ok: false, error: 'UPSTREAM' }; }
    return { ok: true, summary: 'ok' };
  });
}

describe('Н-1 03.12: повтор пересказа грани не несёт скрытую заметку', () => {
  beforeEach(() => { vi.clearAllMocks(); visible.keys = new Set(['n1']); vi.useFakeTimers({ shouldAdvanceTime: true }); });

  it('несвежая грань: заметку скрыли во время первого запроса — повтора нет', async () => {
    facets.rows = [{ id: 'f1', label: 'тема', summary: 'старое', noteIds: ['n1'], dirty: true }];
    hideDuringFirstCall();
    await expect(AIProfileFacetSummarizer.resummarizeDirty()).resolves.toEqual({ count: 0, failed: 1 });
    expect(summarizeFacet).toHaveBeenCalledTimes(1);
  });

  it('новая грань с затравкой: то же', async () => {
    facets.rows = [{ id: 'f2', label: 'тема', summary: '', noteIds: ['n1'], pendingSummary: true, _excerptSeed: ['МАРКЕР_синтетика'] }];
    hideDuringFirstCall();
    await expect(AIProfileFacetSummarizer.summarizePending()).resolves.toEqual({ done: 0, failed: 1 });
    expect(summarizeFacet).toHaveBeenCalledTimes(1);
  });

  it('КОНТРОЛЬ: заметка видима — повтор идёт', async () => {
    facets.rows = [{ id: 'f3', label: 'тема', summary: 'старое', noteIds: ['n1'], dirty: true }];
    summarizeFacet.mockResolvedValueOnce({ ok: false, error: 'UPSTREAM' }).mockResolvedValueOnce({ ok: true, summary: 'ok' });
    await expect(AIProfileFacetSummarizer.resummarizeDirty()).resolves.toEqual({ count: 1, failed: 0 });
    expect(summarizeFacet).toHaveBeenCalledTimes(2);
  });

  // Ворота класса: повтор вызова модели — переприсваивание `x = await AIService.<m>(` —
  // стоит под перечиткой видимости. Сейчас повторы только здесь; новый повтор
  // в другом файле без перечитки — красный.
  it('ворота: каждый повтор вызова модели — под перечиткой видимости', () => {
    const RETRY = /^\s*[a-zA-Z_]+ = await AIService\.[a-zA-Z]+\(/;
    const walk = (d: string, out: string[] = []): string[] => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) { if (n !== '__tests__') walk(p, out); }
        else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
      }
      return out;
    };
    const all = walk('src').filter(f => readFileSync(f, 'utf8').split('\n').some(l => RETRY.test(l)));
    expect(all.map(f => relative(process.cwd(), f).split(sep).join('/'))).toEqual(['src/features/ai/services/AIProfileFacetSummarizer.ts']);
    const bad: string[] = [];
    for (const f of all) {
      const lines = readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (RETRY.test(l) && !/retryStillVisible\(/.test(lines[i - 1] ?? '')) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
