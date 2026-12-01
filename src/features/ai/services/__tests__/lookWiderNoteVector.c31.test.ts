// Случай #31 (30.11): «Посмотри в других моих записях» при неразобранной голосовой
// записи. Запрос «похожих» строился из названия и первых 600 знаков — у голосовой
// записи это дата, время и «добрый вечер». Теперь кандидатов поднимает вектор всей
// заметки, посчитанный разово (К29-2) и не сохранённый. У разобранной — по разбору.
// Над настоящим buildContext и IndexedDB; подменён край (embed, поиск, согласие).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import 'fake-indexeddb/auto';

const h = vi.hoisted(() => ({ consent: true, uid: 'u-c31' }));
vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/supabase/client', () => ({ getSupabase: () => { throw new Error('сети в тесте нет'); } }));
vi.mock('../../../../shared/i18n', () => ({ useLanguage: () => ({ language: 'ru', t: (k: string) => k }) }));
vi.mock('../../../../core/auth', async importActual => ({ ...(await importActual<object>()), getCurrentUser: () => ({ uid: h.uid }) }));
vi.mock('../../../../core/ai/indexingConsent', async importActual => ({ ...(await importActual<object>()), hasIndexingConsent: () => h.consent }));
vi.mock('../../../../core/sync/syncFlags', () => ({ answerChronicleV2Enabled: async () => false, chatInsightsEnabled: async () => false, chatHypothesesEnabled: async () => false }));

import { useAIChatContext } from '../aiChatContext';
import { AIService } from '../AIService';
import * as noteRetriever from '../../utils/noteRetriever';
import { getLocalDb } from '../../../../core/storage/localDb';
import { setEncryptionEnabled, setProfileLoaded } from '../../../../core/crypto/cryptoHelpers';

const OWN = 'local_own';
const BUTTON = 'Посмотри в других моих записях — как это связано?';
// Синтетика: шапка с датой, тема — дальше.
const NOTE = `Добрый вечер, на календаре тридцатое, понедельник. ${'Погулял, убрался. '.repeat(40)}Главное: жду, что другой даст толчок к делу.`;
const doc = (id: string, over: object = {}) => ({
  id, guestId: h.uid, title: 'Аудио', currentVersion: 1, totalWords: 1, totalDuration: 0, sessionsCount: 1,
  firstSessionAt: 1, lastSessionAt: 1, tags: [], ...over,
});
const embed = vi.spyOn(AIService, 'embed');
const search = vi.spyOn(noteRetriever, 'searchNotesMulti');

beforeEach(async () => {
  vi.clearAllMocks();
  h.consent = true;
  setProfileLoaded(h.uid, true);
  setEncryptionEnabled(h.uid, false);
  embed.mockImplementation(async ({ content }) => ({ ok: true, vectors: [content === NOTE ? [1, 0, 0] : [0, 0, 1]], chunks: [], model: 'm', dim: 3 }) as never);
  search.mockResolvedValue({ notes: [], failed: false, degraded: false } as never);
  const db = await getLocalDb();
  for (const s of ['documents', 'aiEmbeddings', 'aiSummaries'] as const) await db.clear(s);
  await db.put('documents', doc(OWN) as never);
});

async function turn(text = BUTTON) {
  const { result } = renderHook(() => useAIChatContext('cbt'));
  return result.current.buildContext({
    text, attached: { blocks: [{ documentId: OWN, title: 'Аудио', content: NOTE }] },
    mood: undefined, messageHistory: [{ role: 'user', content: BUTTON }], isFirstTurn: false, scope: 'wide',
  });
}
const queryVector = () => (search.mock.calls[0]?.[2] as { queryVector?: number[] } | undefined)?.queryVector;

describe('случай #31: «похожие» ищутся по вектору всей заметки', () => {
  // Мутация: убрать `queryEmb = similarQueryVector` → вектор от текста-шапки, красный.
  it('неразобранная: вектор считается по всей заметке в этом ходе и не хранится', async () => {
    await turn();
    expect(search).toHaveBeenCalledOnce();
    expect(queryVector()).toEqual([1, 0, 0]);
    expect(embed.mock.calls.some(c => c[0].content === NOTE)).toBe(true);
    expect(await (await getLocalDb()).get('aiEmbeddings', OWN)).toBeUndefined();
  });

  // У разобранной запрос — её разбор (DLG-Q7, C20-1), вектора заметки не подменяем.
  it('разобранная: вектор — от разбора, текст заметки в embed не уходит', async () => {
    const db = await getLocalDb();
    await db.put('aiEmbeddings', { documentId: OWN, vectors: [[0, 1, 0], [0, 0, 1]], chunkTexts: ['a', 'b'], model: 'm', dim: 3, contentHash: OWN, processedAt: 1, schemaV: 1 } as never);
    await db.put('aiSummaries', { documentId: OWN, summary: 'Про толчок извне', themes: ['Инициатива'], processedAt: 1 } as never);
    await turn();
    expect(embed.mock.calls.some(c => c[0].content === NOTE)).toBe(false);
    expect(embed.mock.calls.some(c => String(c[0].content).includes('Про толчок извне'))).toBe(true);
  });

  it('без согласия на индексацию текст заметки в embed не уходит', async () => {
    h.consent = false;
    await turn();
    expect(embed.mock.calls.some(c => c[0].content === NOTE)).toBe(false);
    expect(queryVector()).toBeUndefined();
  });

  it('заметку скрыли от ИИ — в embed она не уходит', async () => {
    await (await getLocalDb()).put('documents', doc(OWN, { excludedFromAI: true }) as never);
    await turn();
    expect(embed.mock.calls.some(c => c[0].content === NOTE)).toBe(false);
  });
});
