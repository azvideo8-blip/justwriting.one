import { getLocalDb, type AIChatMemory, randomUUID } from '../../../core/storage/localDb';
import { MEMORY_EXTRACT_MAX_MESSAGES, MEMORY_EXTRACT_MAX_MESSAGE_CHARS, INTERNAL_CALL_MAX_INPUT_CHARS } from '../../../shared/ai/aiPolicy';
import { stripEchoedAssistantText } from '../../../shared/ai/memoryGrounding';
import { AIService } from './AIService';
import { cosineSimilarity } from '../utils/vectorSearch';
import { reportError } from '../../../shared/errors/reportError';
import { reportAIDegradation } from '../utils/aiDegradationReporter';
import { LocalStoreSyncService, cloudBaseOf } from '../../../core/services/LocalStoreSyncService';
import { getCurrentUser } from '../../../core/auth';
import { hasIndexingConsent } from '../../../core/ai/indexingConsent';
import { derivedWriteGuard } from '../../../core/ai/derivedGeneration';
import { putDerived } from '../../../core/ai/derivedWrite';
import { withMessageIds } from '../../../core/storage/dialogueMerge';
import { toApiContent, API_MSG_CAP, type AttachedParseOptions } from '../utils/aiChatTransport';
import { extractCitationIds } from './chatContext/citations';
import { isExcludedFromAI } from '../utils/isExcludedFromAI';
import { type CitableNoteDoc, hiddenNoteIdsFromDocs, topicHidden } from '../utils/hiddenNoteIds';


type MemoryKind = 'fact' | 'insight' | 'commitment' | 'preference';

const VALID_KINDS: MemoryKind[] = ['fact', 'insight', 'commitment', 'preference'];

function coerceKind(kind: string): MemoryKind {
  return VALID_KINDS.includes(kind as MemoryKind) ? (kind as MemoryKind) : 'fact';
}

const normalizeConclusion = (text: string): string => text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

function docsById(docs: ReadonlyArray<CitableNoteDoc>): Map<string, CitableNoteDoc> {
  const byId = new Map<string, CitableNoteDoc>();
  for (const d of docs) {
    byId.set(d.id, d);
    if (d.uuid) byId.set(d.uuid, d);
    if (d.linkedCloudId) byId.set(d.linkedCloudId, d);
  }
  return byId;
}

/**
 * AP-2: память, у которой известны источники, не отдаётся, если хоть один из
 * них скрыт, в корзине или удалён. Память без источников — накопленная до
 * 0.10.4: не отдаётся, пока человек её не просмотрит (решение владельца, «в»).
 */
function memorySourcesVisible(memory: AIChatMemory, byId: Map<string, CitableNoteDoc>): boolean {
  const ids = memory.sourceDocumentIds;
  // Решение владельца 2026-10-20 (AP-2, «в»): источник неизвестен (память до
  // 0.10.4) — ИИ её не получает, пока человек не вернул её в контекст.
  if (ids === undefined) return memory.reviewedAt !== undefined;
  return ids.every(id => {
    const doc = byId.get(id);
    return !!doc && !isExcludedFromAI(doc);
  });
}

/**
 * Аудит 12.12 (Н-2): удаление разговора стирает его память, но надгробие ставится
 * после (removeDialogueTraces ждёт замок граней), и извлечение могло дописать
 * память в это окно. Память разговора-надгробия ИИ не получает. Головы читаются
 * по одной и только для отобранного (до `limit`): `aiDialogues` — самое большое
 * ИИ-хранилище, целиком на каждый ход его не читаем. Головы нет — не ужесточаем.
 */
export async function dropDeadDialogueMemories(memories: ReadonlyArray<AIChatMemory>, limit = Infinity): Promise<AIChatMemory[]> {
  const db = await getLocalDb();
  const dead = new Map<string, boolean>();
  const out: AIChatMemory[] = [];
  for (const m of memories) {
    if (out.length >= limit) break;
    const id = m.sourceDialogueId;
    if (id) {
      if (!dead.has(id)) dead.set(id, !!(await db.get('aiDialogues', id))?.deletedAt);
      if (dead.get(id)) continue;
    }
    out.push(m);
  }
  return out;
}

/** Память без источника, ещё не просмотренная человеком (не уходит ИИ). */
export function isUnreviewedLegacyMemory(memory: AIChatMemory): boolean {
  return memory.sourceDocumentIds === undefined && memory.reviewedAt === undefined;
}

/** Память, которую можно отдать ИИ: источники видимы, старая — просмотрена. */
export function usableMemories(memories: ReadonlyArray<AIChatMemory>, docs: ReadonlyArray<CitableNoteDoc>): AIChatMemory[] {
  const byId = docsById(docs);
  return memories.filter(m => memorySourcesVisible(m, byId));
}

export const AIChatMemoryService = {
  async extractFromDialogue(dialogueId: string, messages: { role: string; content: string; type?: string | undefined; id?: string | undefined }[], parseOpts?: AttachedParseOptions): Promise<void> {
    const userMessages = messages.filter(m => m.role === 'user' && m.content.trim().length > 10);
    if (userMessages.length < 2) return;

    try {
      const db = await getLocalDb();
      const docs = await db.getAll('documents');
      const byId = docsById(docs);
      // Аудит 12.12 (Н-2): разговор удалён (надгробие) или его нет — реплики модели
      // не уходят. Сбой чтения — «нет ответа», не «можно».
      const head = await db.get('aiDialogues', dialogueId);
      if (!head || head.deletedAt) return;
      const dialogue = withMessageIds(head);
      // EC-11 (владелец 03.12): разговор о скрытой заметке — память не извлекается.
      // Реплики человека о ней рассказывают о самой заметке; итог и выводы такого
      // разговора уже не строятся (M-2), память была последним путём к модели.
      // Тема — по общему uuid (случай #31); заметки нет — «скрыто» (S-51).
      if (topicHidden(dialogue, hiddenNoteIdsFromDocs(docs)) || parseOpts?.topicHidden) return;

      // S-29: курсор — id последней извлечённой реплики, а не позиция. Позиция
      // ломалась, стоило слиянию вставить ход в середину: память либо молчала,
      // либо переизвлекала то, что уже извлечено. Старый индекс переживается в id
      // на месте, дальше курсор живёт только по id.
      // S-35: старт окна — позиция курсора в самом окне (окно несёт id своих
      // реплик). Прежний сдвиг «по разнице длин» считал, что хвост окна и хвост
      // записи совпадают, — после слияния это не так, и уже извлечённое
      // уходило в модель второй раз.
      const OVERLAP = 2;
      const legacyIdx = dialogue.lastExtractedIdx ?? 0;
      const cursorId = dialogue.lastExtractedMessageId
        ?? dialogue.messages[legacyIdx]?.id
        ?? undefined;
      const inWindow = cursorId ? messages.findIndex(m => m.id === cursorId) : -1;
      const storedAt = cursorId ? dialogue.messages.findIndex(m => m.id === cursorId) : -1;
      const startIdx = inWindow >= 0
        ? Math.max(0, inWindow - OVERLAP)
        : storedAt >= 0
          ? Math.max(0, storedAt - OVERLAP)
          : Math.max(0, legacyIdx - OVERLAP);

      const candidateMessages = messages.slice(startIdx);
      // Пределы берутся из общей константы, а не переписываются здесь руками:
      // раньше схема на сервере разрешала 30, срез брал 40, а комментарий
      // обещал 50 — разговор длиннее тридцати реплик отлетал с «Invalid
      // payload», и память переставала извлекаться у тех, кто говорит много.
      const bounded = candidateMessages.length > MEMORY_EXTRACT_MAX_MESSAGES
        ? candidateMessages.slice(-MEMORY_EXTRACT_MAX_MESSAGES)
        : candidateMessages;

      // RA1-13 (п.10 отчёта RA-1): окно извлечения — только реплики человека.
      // Ответы ассистента раньше ехали сюда (600 знаков) и становились «фактом
      // о человеке» (живые 8.2, 9.1→10.3): модель пересказывает чужое как
      // своё, и отличить её вывод от слов человека после ответа уже нельзя.
      // Ответ ИИ не идёт даже как контекст — именно он и был источником.
      //
      // Отбор по role: схема проверяет именно role, и сообщение с role:'system'
      // раньше проходило фильтр по type и валило запрос целиком.
      //
      // К28-3: человек иногда вставляет в реплику слова модели (фразу в кавычках или
      // кусок ответа) и соглашается — такой текст вычитается ДО отправки. Ответы модели
      // служат только для вычитания на клиенте; на сервер уходят очищенные реплики человека.
      const assistantTexts = bounded
        .filter(m => m.role === 'assistant' && m.type !== 'system')
        .map(m => m.content);
      const recent = bounded
        .filter(m => m.role === 'user')
        .map(m => ({ role: 'user' as const, content: stripEchoedAssistantText(m.content, assistantTexts).slice(0, MEMORY_EXTRACT_MAX_MESSAGE_CHARS) }))
        .filter(m => m.content.trim().length > 0);
      if (recent.length === 0) return;

      // DA-2: ограничить суммарный вход памяти до INTERNAL_CALL_MAX_INPUT_CHARS (4000)
      let totalChars = 0;
      const cappedRecent: typeof recent = [];
      for (let i = recent.length - 1; i >= 0; i--) {
        const msg = recent[i]!;
        if (totalChars + msg.content.length <= INTERNAL_CALL_MAX_INPUT_CHARS) {
          cappedRecent.unshift(msg);
          totalChars += msg.content.length;
        } else {
          const remaining = INTERNAL_CALL_MAX_INPUT_CHARS - totalChars;
          if (remaining > 50) {
            cappedRecent.unshift({ ...msg, content: msg.content.slice(0, remaining) });
          }
          break;
        }
      }
      if (cappedRecent.length === 0) return;

      // AP-2: источники новой памяти — видимые заметки, на которые ссылается
      // окно извлечения: скрытые от ИИ отсекаются фильтром ниже, заглушки в
      // тексте уже нет (BR-14: комментарий про «заменены заглушкой выше»
      // устарел со времён RA1-13).
      const visibleSourceIds = [...new Set(cappedRecent.flatMap(m => extractCitationIds(m.content)))]
        .filter(id => {
          const doc = byId.get(id);
          return !!doc && !isExcludedFromAI(doc);
        });
      // Аудит 15.12: «Удалить все данные ИИ» или уборка цитаты посреди вызова модели
      // и векторизации — память не пишется (поколение по локальным номерам, как поднимает уборка).
      const guard = derivedWriteGuard(getCurrentUser()?.uid, visibleSourceIds.map(id => byId.get(id)?.id ?? id));
      const sourceDocumentIds = visibleSourceIds
        // Приёмка ai-privacy (M-1): постоянный номер, а не локальный — на другом
        // устройстве у заметки свой локальный номер, и память по нему «теряла»
        // источник и не отдавалась вовсе.
        .map(id => byId.get(id)?.uuid ?? id);

      const result = await AIService.extractChatMemory({ messages: cappedRecent });
      if (!result.ok) {
        reportAIDegradation({
          feature: 'chat_memory_extract',
          cause: result.error,
          action: 'Извлечение долговременных воспоминаний из диалога',
          impact: 'Новые воспоминания не извлечены',
        });
        return;
      }

      const uid = getCurrentUser()?.uid;
      const canEmbed = uid ? hasIndexingConsent(uid) : false;
      // CHATFIX-3 fix: embed each memory separately. A single combined
      // embedding made all items share one vector, breaking per-memory
      // retrieval and dedup. Extraction is throttled to every 3rd turn, so
      // these few small embeds are cheap (and limit-exempt).
      // Ревью 0.11.56: разговор удалён за время вызова модели — векторы не считаем впустую.
      const before = result.memories.length > 0 ? await db.get('aiDialogues', dialogueId) : undefined;
      if (result.memories.length > 0 && (!before || before.deletedAt)) return;
      const vectors: Array<number[] | undefined> = [];
      for (const mem of result.memories) {
        let vector: number[] | undefined;
        if (canEmbed) {
          const embResult = await AIService.embed({ content: mem.text });
          if (!embResult.ok) {
            reportAIDegradation({
              feature: 'chat_memory_embed',
              cause: embResult.error,
              action: 'Построение вектора для воспоминания',
              impact: 'Воспоминание сохранено без вектора',
            });
          }
          vector = embResult.ok && embResult.vectors[0] ? embResult.vectors[0] : undefined;
        }
        vectors.push(vector);
      }
      // Аудит 15.12-2 (Qoder Н-3): страж — до курсора. Отказ оставляет курсор на месте,
      // и окно уходит модели ещё раз: иначе память всего окна терялась навсегда.
      if (!guard.current()) return;

      // S-35: запись перечитывается после вызова модели в одной транзакции, и
      // правится только курсор. Запись целиком из снимка «до вызова» уносила
      // ход, дописанный за время вызова, и возвращала удалённую реплику.
      // Курсор — последняя реально отправленная реплика: по id, если окно его
      // несёт, иначе по тексту (свежий вопрос в окне ещё без id).
      const lastSent = [...bounded].reverse().find(m => m.role === 'user' || m.role === 'assistant')!;
      const tx = db.transaction('aiDialogues', 'readwrite');
      const stored = await tx.store.get(dialogueId);
      // M-4: курсор извлечения не пишется в надгробие — удалённый диалог
      // оставался бы в облаке живой записью с новой отметкой. Аудит 12.12 (Н-2):
      // и память удалённого за время вызова разговора не пишется.
      if (!stored || stored.deletedAt) { await tx.done; return; }
      const fresh = withMessageIds(stored);
      const sentId = lastSent.id && fresh.messages.some(m => m.id === lastSent.id) ? lastSent.id : undefined;
      const cursor = sentId ?? [...fresh.messages].reverse().find(m =>
        m.role === lastSent.role && (m.content === lastSent.content || toApiContent(m.content, API_MSG_CAP, parseOpts) === lastSent.content))?.id;
      if (cursor) {
        fresh.lastExtractedMessageId = cursor;
        delete fresh.lastExtractedIdx;
      } else {
        // Пока сохранённый диалог не содержит переданного (detached-режим,
        // тесты), курсор остаётся позиционным.
        fresh.lastExtractedIdx = messages.length;
      }
      await tx.store.put(fresh);
      // И в выгрузку строку ставит тот же писатель: надгробие без единого
      // изменения уезжало в облако на каждом извлечении памяти.
      LocalStoreSyncService.scheduleStoreSync('aiDialogues', dialogueId);
      await tx.done;

      if (result.memories.length === 0) return;
      const now = Date.now();
      const existing = await db.getAll('aiChatMemory');

      for (const [i, mem] of result.memories.entries()) {
        const vector = vectors[i];
        if (!guard.current()) return;
        let isDuplicate = false;
        if (vector) {
          for (const existingMem of existing) {
            if (existingMem.vector && cosineSimilarity(vector, existingMem.vector) > 0.92) {
              isDuplicate = true;
              // Непросмотренная старая память остаётся старой: новые источники не
              // делают известным то, что в ней накоплено раньше (AP-2, «в»).
              let sourcesChanged = false;
              if (!isUnreviewedLegacyMemory(existingMem)) {
                const mergedSources = new Set([...(existingMem.sourceDocumentIds ?? []), ...sourceDocumentIds]);
                sourcesChanged = mergedSources.size !== (existingMem.sourceDocumentIds?.length ?? 0);
                if (sourcesChanged) existingMem.sourceDocumentIds = [...mergedSources];
              }
              if (mem.text.length > existingMem.text.length) {
                existingMem.text = mem.text;
                existingMem.updatedAt = now;
                existingMem.vector = vector;
                if (!(await putDerived(db, 'aiChatMemory', existingMem, guard, null))) return;
                LocalStoreSyncService.scheduleStoreSync('aiChatMemory', existingMem.id);
              } else if (sourcesChanged) {
                existingMem.updatedAt = now;
                if (!(await putDerived(db, 'aiChatMemory', existingMem, guard, null))) return;
                LocalStoreSyncService.scheduleStoreSync('aiChatMemory', existingMem.id);
              }
              break;
            }
          }
        }

        if (!isDuplicate) {
          const entry: AIChatMemory = {
            id: randomUUID(),
            kind: coerceKind(mem.kind),
            text: mem.text,
            sourceDialogueId: dialogueId,
            createdAt: now,
            updatedAt: now,
          };
          if (vector) entry.vector = vector;
          // Всегда, и пустым списком: «цитат не было» — известный источник, а не
          // старая память без источника.
          entry.sourceDocumentIds = sourceDocumentIds;
          if (!(await putDerived(db, 'aiChatMemory', entry, guard, null))) return;
          LocalStoreSyncService.scheduleStoreSync('aiChatMemory', entry.id);
          existing.push(entry);
        }
      }
    } catch (e) {
      reportError(e, { action: 'ai_chat_memory_extract' });
    }
  },

  // Store an explicit memory unit (e.g. from a 👍/👎 on an answer). Embedded so it
  // surfaces in future turns via getRelevant — feeds the preference layer directly.
  // Dedups: same kind + (identical trimmed text OR cosine>0.92) bumps updatedAt
  // instead of stacking a duplicate row.
  // `false` — не записано (сбой уже в отчёте): «Учту» после 👍/👎 без записи было неправдой.
  async addManual(kind: MemoryKind, text: string, sourceDialogueId?: string): Promise<boolean> {
    if (!text.trim()) return false;
    try {
      const db = await getLocalDb();
      const now = Date.now();
      const trimmed = text.trim();
      const uid = getCurrentUser()?.uid;
      const canEmbed = uid ? hasIndexingConsent(uid) : false;
      // Аудит 15.12-2 (Qoder Н-1): «Удалить все данные ИИ» за время векторизации —
      // память не возвращается.
      const guard = derivedWriteGuard(uid, []);
      const embResult = canEmbed ? await AIService.embed({ content: text }) : null;
      const vector = embResult?.ok && embResult.vectors[0] ? embResult.vectors[0] : undefined;

      const existing = await db.getAll('aiChatMemory');
      if (!guard.current()) return false;

      for (const existingMem of existing) {
        if (existingMem.kind !== kind) continue;
        const isTextDup = existingMem.text.trim() === trimmed;
        const isVectorDup = !!(vector && existingMem.vector && cosineSimilarity(vector, existingMem.vector) > 0.92);
        if (isTextDup || isVectorDup) {
          if (text.length > existingMem.text.length) {
            existingMem.text = text;
            if (vector) existingMem.vector = vector;
          }
          existingMem.updatedAt = now;
          if (!(await putDerived(db, 'aiChatMemory', existingMem, guard, null))) return false;
          LocalStoreSyncService.scheduleStoreSync('aiChatMemory', existingMem.id);
          return true;
        }
      }

      const entry: AIChatMemory = {
        id: randomUUID(),
        kind,
        text,
        sourceDialogueId: sourceDialogueId ?? 'manual',
        createdAt: now,
        updatedAt: now,
        // Записал сам человек — источник известен.
        sourceDocumentIds: [],
      };
      if (vector) entry.vector = vector;
      if (!(await putDerived(db, 'aiChatMemory', entry, guard, null))) return false;
      LocalStoreSyncService.scheduleStoreSync('aiChatMemory', entry.id);
      return true;
    } catch (e) {
      reportError(e, { action: 'ai_chat_memory_add_manual' });
      return false;
    }
  },

  async getRelevant(queryVector: number[], k = 5): Promise<AIChatMemory[]> {
    const db = await getLocalDb();
    const all = await db.getAll('aiChatMemory');
    if (all.length === 0) return [];
    const byId = docsById(await db.getAll('documents'));

    const ranked = all
      // DI-3: вывод в общий блок памяти не идёт (вспоминание — своим путём, DI-7).
      .filter(m => m.kind !== 'conclusion')
      .filter(m => m.vector)
      .filter(m => memorySourcesVisible(m, byId))
      .map(m => ({ m, sim: cosineSimilarity(queryVector, m.vector!) }))
      .sort((a, b) => b.sim - a.sim)
      .map(({ m }) => m);
    return dropDeadDialogueMemories(ranked, k);
  },

  async getAll(): Promise<AIChatMemory[]> {
    const db = await getLocalDb();
    return db.getAll('aiChatMemory');
  },

  /**
   * DI-3: подтверждённый вывод собеседника. Дубль (тот же текст после нормализации) — не новая
   * запись, а обновление отметки подтверждения. `vector` не заполняется: вспоминание идёт без
   * векторов и не зависит от согласия на индексацию. `sourceDocumentIds` — всегда массив: без него
   * запись считалась бы «старой без источника» и ИИ не отдавалась (`memorySourcesVisible`).
   */
  async addConclusion(input: {
    text: string;
    context: string;
    dialogueId: string;
    messageId: string;
    sourceDocumentIds: string[];
    confirmedBy: 'reply' | 'button';
  }): Promise<'saved' | 'duplicate' | 'failed'> {
    try {
      const db = await getLocalDb();
      const guard = derivedWriteGuard(getCurrentUser()?.uid, []);
      const now = Date.now();
      const key = normalizeConclusion(input.text);
      const existing = (await db.getAll('aiChatMemory')).find(m => m.kind === 'conclusion' && normalizeConclusion(m.text) === key);
      if (existing) {
        existing.confirmedAt = now;
        existing.updatedAt = now;
        if (!(await putDerived(db, 'aiChatMemory', existing, guard, null))) return 'failed';
        LocalStoreSyncService.scheduleStoreSync('aiChatMemory', existing.id);
        return 'duplicate';
      }
      const entry: AIChatMemory = {
        id: randomUUID(),
        kind: 'conclusion',
        text: input.text,
        context: input.context.slice(0, 300),
        sourceDialogueId: input.dialogueId,
        sourceMessageId: input.messageId,
        sourceDocumentIds: input.sourceDocumentIds,
        confirmedAt: now,
        confirmedBy: input.confirmedBy,
        createdAt: now,
        updatedAt: now,
      };
      if (!(await putDerived(db, 'aiChatMemory', entry, guard, null))) return 'failed';
      LocalStoreSyncService.scheduleStoreSync('aiChatMemory', entry.id);
      return 'saved';
    } catch (e) {
      reportError(e, { action: 'memory_add_conclusion' });
      return 'failed';
    }
  },

  /** DI-3: выводы, новые сверху. Ошибку чтения НЕ ловим: вызывающий обязан отличить сбой от «пусто». */
  async getConclusions(): Promise<AIChatMemory[]> {
    const db = await getLocalDb();
    const all = await db.getAll('aiChatMemory');
    return all.filter(m => m.kind === 'conclusion').sort((a, b) => b.createdAt - a.createdAt);
  },

  /** DI-3: выводы, которые можно отдать ИИ: опора не скрыта, не в корзине, не удалена. */
  async getUsableConclusions(docs: ReadonlyArray<CitableNoteDoc>): Promise<AIChatMemory[]> {
    return dropDeadDialogueMemories(usableMemories(await AIChatMemoryService.getConclusions(), docs));
  },

  // AX-8: Always retrieve preference-type memories (not by similarity) so 👍/👎
  // feedback reliably reaches the model's system prompt every turn.
  async getPreferences(): Promise<AIChatMemory[]> {
    const db = await getLocalDb();
    const all = await db.getAll('aiChatMemory');
    const byId = docsById(await db.getAll('documents'));
    const prefs = all
      .filter(m => m.kind === 'preference')
      .filter(m => memorySourcesVisible(m, byId))
      .sort((a, b) => b.createdAt - a.createdAt);
    return dropDeadDialogueMemories(prefs, 5);
  },

  /** «Вернуть в контекст»: человек просмотрел старую память без источника. */
  async markReviewed(id: string): Promise<void> {
    const db = await getLocalDb();
    const guard = derivedWriteGuard(getCurrentUser()?.uid, []);
    const mem = await db.get('aiChatMemory', id);
    if (!mem) return;
    mem.reviewedAt = Date.now();
    if (!(await putDerived(db, 'aiChatMemory', mem, guard, null))) return;
    LocalStoreSyncService.scheduleStoreSync('aiChatMemory', id);
  },

  async delete(id: string): Promise<void> {
    const db = await getLocalDb();
    // SYS-5: удаляется версия, которую видели; чужая правка этого факта не стирается.
    const seen = await db.get('aiChatMemory', id);
    await db.delete('aiChatMemory', id);
    LocalStoreSyncService.scheduleStoreDelete('aiChatMemory', id, cloudBaseOf('aiChatMemory', seen));
  },

  async deleteAll(): Promise<void> {
    const db = await getLocalDb();
    const all = await db.getAll('aiChatMemory');
    await db.clear('aiChatMemory');
    for (const m of all) {
      // «Забыть всё» — любая версия: человек просит забыть всё, а не одну правку.
      LocalStoreSyncService.scheduleStoreDelete('aiChatMemory', m.id, 'any');
    }
  },

  async deleteByDialogue(dialogueId: string): Promise<void> {
    if (dialogueId === 'manual') return;
    const db = await getLocalDb();
    const tx = db.transaction('aiChatMemory', 'readwrite');
    const index = tx.store.index('by-dialogue');
    const keys = await index.getAllKeys(IDBKeyRange.only(dialogueId));
    for (const key of keys) {
      await tx.store.delete(key);
      // Разговор удалён — его факты уходят в любой версии.
      LocalStoreSyncService.scheduleStoreDelete('aiChatMemory', String(key), 'any');
    }
    await tx.done;
  },

  // One-time cleanup: remove exact-duplicate entries (same kind + identical
  // trimmed text), keeping the newest. Returns how many were removed.
  async cleanupDuplicates(): Promise<number> {
    try {
      const db = await getLocalDb();
      const all = await db.getAll('aiChatMemory');

      const groups = new Map<string, AIChatMemory[]>();
      for (const mem of all) {
        const key = `${mem.kind}|${mem.text.trim()}`;
        const group = groups.get(key);
        if (group) group.push(mem);
        else groups.set(key, [mem]);
      }

      let removed = 0;
      for (const group of groups.values()) {
        if (group.length <= 1) continue;
        group.sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
        for (let i = 1; i < group.length; i++) {
          await db.delete('aiChatMemory', group[i]!.id);
          removed++;
        }
      }
      return removed;
    } catch (e) {
      reportError(e, { action: 'ai_chat_memory_cleanup_duplicates' });
      return 0;
    }
  },
};
