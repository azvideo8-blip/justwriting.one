import { sendError } from './sendError';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { streamText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { requireSession } from './auth';
import { postgresAiContext } from './postgresAiContext';
import { buildChatSystemPrompt, sanitizeAiInputShared, assembleChatPromptParams, isLongNoteTurn, chatInputSchema, withReasoningLanguage, withEnglishNudge, type ReplyLanguage } from '../src/shared/ai/buildChatPrompt.js';
import { resolveAiChatModel, resolveChatModel, resolveChatSlowFallbackModel } from '../src/shared/ai/requestConfig.js';
import { logChatShape, chatEndRecorder, answerHitLimit, type ChatEndSignals } from '../src/shared/ai/chatShape.js';
import { auditAnswer, type TurnAudit } from '../src/shared/ai/answerAudit.js';
import { taPartNamed } from '../src/shared/ai/taRule.js';
import { countAddressMismatch } from '../src/shared/ai/addressForm.js';
import { SUMMARY_TURN_LINE, summaryChecked } from '../src/shared/ai/summaryTurn.js';
import { quoteMaterialsText } from '../src/shared/ai/quoteGuard.js';
import { safeErrorShape, isQuotaRefusal } from '../src/shared/ai/errorShape.js';
import { needsEnglishNudge, questionPart } from '../src/shared/ai/languageNudge.js';
import { validateInternalCallRestrictions, getMaxTokens, REASONING_MAX_TOKENS, estimateInputTokens, assertNoSystemPromptInjection, createCallReservation, acquireChatReservation, answerCutNote, type CallReservation, type SettleReason, type CallReservationUsage } from '../src/shared/ai/aiPolicy.js';
import { AiError, type GlobalReservation } from '../src/shared/ai/context.js';
import { MAX_REQUEST_BODY_BYTES, DAILY_LIMIT, ADMIN_DAILY_LIMIT } from './ai/pure';
import { makeSlowFallbackFetch } from './chatSlowFallback';

// AUDIT-part3 2: все ответы ошибок ушли через sendError (единая форма
// {error:{code,message}}); локальный json-хелпер удалён как неиспользуемый.

function readBody(req: IncomingMessage, maxBytes = MAX_REQUEST_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        // R4-051: destroy() рвал сокет до ответа — клиент получал EPIPE вместо
        // 413. Чтение останавливается; ответ уходит с Connection: close.
        req.pause();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

const AI_BASE_URL = process.env.AI_BASE_URL ?? 'https://routerai.ru/api/v1';
// MD-1: у диалога своя модель (`AI_CHAT_MODEL`), служебные `generate()` —
// по-прежнему на `OPENROUTER_MODEL`. Замер: v4.1-flash проваливает 24 % ходов
// против 39 % у v4-flash при том же промпте и коде (стенд arch-2026-10-11).
const ACTIVE_CHAT_MODEL = resolveAiChatModel();
// Ревью MD-1: служебные вызовы через этот же маршрут (`callType`: название
// диалога, сводка, профиль) — не живой диалог и на новой модели не мерились.
// Они остаются на модели служебных `generate()`.
const SERVICE_MODEL = resolveChatModel();
// Запасная модель медленного хода (см. chatFetch ниже) — с 0.11.58 своя, не служебная.
const CHAT_FALLBACK_MODEL = resolveChatSlowFallbackModel();
// Ограничение контура обработки (ст. 12 152-ФЗ). Проверено 2026-09-20:
// эмбеддинги теперь локальные и флага не замечают; включение флага упирается
// в смену модели на `yandex/*`, так как deepseek/deepseek-v4-flash под ru недоступен.
// См. docs/audit-2026-09-20-outbound-pii.md (OUT-1).
export const AI_PROVIDER_COUNTRY = process.env.AI_PROVIDER_COUNTRY ?? '';
const providerRouting = AI_PROVIDER_COUNTRY ? { country: AI_PROVIDER_COUNTRY } : undefined;

/**
 * Отказ поставщика до первого слова: кончились средства или лимит ключа — свой код, иначе
 * клиент показывал «модель не отвечает» (хвост Н-6, 0.11.42; 403 — дейлик 09.12 Н-5). AI SDK
 * кладёт статус и тело в APICallError.statusCode/responseBody, после повторов — в
 * RetryError.lastError. Правило одно с вызываемым путём — isQuotaRefusal.
 */
function upstreamFailureCode(err: unknown): 'UPSTREAM_QUOTA' | 'UPSTREAM_ERROR' {
  type Call = { statusCode?: unknown; responseBody?: unknown };
  const e = err as (Call & { lastError?: Call }) | null | undefined;
  const call = e?.statusCode !== undefined ? e : e?.lastError;
  return isQuotaRefusal(call?.statusCode, call?.responseBody) ? 'UPSTREAM_QUOTA' : 'UPSTREAM_ERROR';
}

/**
 * AI-1: Reasoning effort for chat mode.
 * Measured on deepseek/deepseek-v4-flash via RouterAI (scripts/ai-bench/reasoning-bench.mjs, 2026-08-20):
 * - effort: 'high'   -> 16342 chars deliberation, 5695 chars answer, 7252 tokens, 69.7 s
 * - effort: 'medium' ->  8617 chars deliberation, 6019 chars answer, 4547 tokens, 44.0 s
 * - effort: 'low'    ->  1737 chars deliberation, 4523 chars answer, 2017 tokens, 21.0 s (3.6x cheaper, 3.3x faster)
 * - effort: 'none'   ->     0 chars deliberation, 4651 chars answer, 1591 tokens, 17.0 s
 *
 * `low` provides a concise visible chain of thought while avoiding the massive token and latency inflation of `high`.
 *
 * IMPORTANT: Do NOT confuse this with the generate() path in api/ai/provider.ts!
 * In generate(), the baseline request had no reasoning parameter (~61 tokens), where reasoning_effort: 'none' is correct.
 * Here in chat, the mode is explicitly enabled by the user and the baseline was 'high'. Setting effort: 'low' cuts
 * deliberation tokens by ~90% while still streaming a chain of thought to the user.
 * Re-measure if changing models.
 */
export const CHAT_REASONING_EFFORT = 'low';

// DA-18: поставщик оборвал ответ посреди потока. Статус уже 200, заголовки ушли —
// единственный честный способ сказать об этом — дописать строку в сам ответ.
// Без неё человек видел обрезанный текст как законченный.
export const STREAM_BROKEN_NOTE = '\n\n— Ответ оборвался: поставщик ИИ прервал его на середине. Попробуйте ещё раз.';

/**
 * К39-2 (журнал 09.12 07:34:45 UTC): выкатка перезапустила сервер посреди ответа —
 * поток закрылся как штатный конец, и клиент сохранил огрызок без пометки (а модель
 * следующим ходом приняла оборванную фразу за слова человека). На SIGTERM живые
 * потоки получают строку обрыва и закрываются. Падение без SIGTERM (OOM, kill -9)
 * так не закрыть — ponytail: потолок; признак конца в протоколе, если это всплывёт.
 */
export const STREAM_RESTART_NOTE = '\n\n— Ответ оборвался: сервер перезапускался. Попробуйте ещё раз.';
const liveStreams = new Map<ServerResponse, () => void>();
// Ревью 0.11.47: закрытый на SIGTERM ход в [chat-end] — server_restart, а не client_abort.
const restartedStreams = new WeakSet<ServerResponse>();
function trackLiveStream(res: ServerResponse, abort: () => void): void {
  liveStreams.set(res, abort);
  res.once('close', () => liveStreams.delete(res));
}
/** Сервер останавливается: дописать живым потокам пометку и закрыть их. Возвращает их число. */
export function endLiveStreams(): number {
  let n = 0;
  for (const [res, abort] of liveStreams) {
    restartedStreams.add(res);
    if (!res.destroyed && !res.writableEnded) { res.write(STREAM_RESTART_NOTE); res.end(); n++; }
    abort();
  }
  liveStreams.clear();
  return n;
}

const ruOnlyFetch: typeof fetch = async (input, init) => {
  if (typeof init?.body === 'string') {
    try {
      const parsed: unknown = JSON.parse(init.body);
      if (providerRouting && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        init = { ...init, body: JSON.stringify({ ...parsed, provider: providerRouting }) };
      }
    } catch { /* не JSON — отдаём как есть */ }
  }
  return fetch(input, init);
};

// Владелец 19.11: медленная основная модель диалога (v4.1-flash, проба — 30 с до
// первого слова) — через 12 с тот же запрос уходит к запасной (OPENROUTER_MODEL или
// закреплённая v4-flash: с 0.11.58 чат и служебные на одной модели).
// Строка журнала — только модели и время, без содержимого.
const CHAT_FIRST_TOKEN_MS = 12_000;
/** Аудит 0.11.58 (Н-E): обёртка на каждый ход — учёт узнаёт об уходе к запасной от неё,
 *  а не по префиксу имени модели (подвижный слаг может начинаться так же). */
const chatFetchFor = (onFallback: () => void) => makeSlowFallbackFetch(ruOnlyFetch, {
  primaryModel: ACTIVE_CHAT_MODEL,
  fallbackModel: CHAT_FALLBACK_MODEL,
  firstTokenMs: CHAT_FIRST_TOKEN_MS,
  onFallback: ({ from, to, waitedMs }) => {
    onFallback();
    console.warn(`[chat-fallback] from=${from} to=${to} waited_ms=${waitedMs}`);
  },
});

async function getActiveModel(isInternalCall = false): Promise<string> {
  return isInternalCall ? SERVICE_MODEL : ACTIVE_CHAT_MODEL;
}

async function attachQuotaHeaders(res: ServerResponse, uid: string): Promise<void> {
  if (res.headersSent) return;
  let headers: Record<string, string>;
  try {
    const quota = await postgresAiContext.getDailyLimitCount(uid);
    const isAdmin = await postgresAiContext.readIsAdmin(uid);
    headers = {
      'X-AI-Quota-Used': String(quota.used),
      'X-AI-Quota-Limit': String(isAdmin ? ADMIN_DAILY_LIMIT : DAILY_LIMIT),
      'X-AI-Reasoning-Used': String(quota.reasoningUsed ?? 0),
      'X-AI-Reasoning-Limit': process.env.AI_REASONING_DAILY_LIMIT || '5',
    };
  } catch {
    // SA-2: молчаливое отсутствие заголовков клиент читает как «ничего не
    // изменилось» и продолжает показывать прошлое подтверждённое число.
    headers = { 'X-AI-Quota-Status': 'unavailable' };
  }
  try {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  } catch { /* head успел уйти раньше — тело ответа важнее счётчика */ }
}

async function getChatModel(isInternalCall = false, onFallback: () => void = () => {}) {
  return createOpenAI({
    baseURL: AI_BASE_URL,
    ...(process.env.OPENROUTER_API_KEY ? { apiKey: process.env.OPENROUTER_API_KEY } : {}),
    fetch: isInternalCall ? ruOnlyFetch : chatFetchFor(onFallback),
  }).chat(isInternalCall ? SERVICE_MODEL : ACTIVE_CHAT_MODEL);
}

type OrDelta = { reasoning_content?: string; reasoning?: string; content?: string };
type OrChunk = {
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: Array<{ delta?: OrDelta; finish_reason?: string | null }>;
  error?: unknown;
};

interface Settlement {
  readonly usageRecorded?: boolean | undefined;
  readonly upstreamProduced?: boolean | undefined;
  readonly settled?: boolean | undefined;
  markUpstreamProduced: (chars?: number) => void;
  markSent: () => void;
  recordUsage: (tokensIn: number, tokensOut: number, opts?: { model?: string; fn?: string }) => Promise<void>;
  settle: (reason: SettleReason, usage?: CallReservationUsage) => Promise<void>;
}

// Одно правило — одна реализация. Две ветки стрима уже разошлись однажды:
// AG-BILL-2 починил ветку рассуждений, а обычный чат остался без возврата на
// девять релизов, потому что чинить пришли в тот файл, где искали.
function createSettlement(
  uid: string,
  isInternalCall: boolean,
  reservation: GlobalReservation | null,
  chargedDay: string,
  estimatedInputTokens?: number,
  kind: 'chat' | 'reasoning' | string = 'chat',
): Settlement {
  const effectiveKind = isInternalCall ? 'internal_chat' : kind;
  const callRes = createCallReservation(
    postgresAiContext,
    uid,
    isInternalCall ? 'bulk' : 'user',
    chargedDay,
    reservation,
    estimatedInputTokens,
    effectiveKind,
  );
  return {
    get usageRecorded() {
      return callRes.usageRecorded;
    },
    get upstreamProduced() {
      return callRes.upstreamProduced;
    },
    get settled() {
      return callRes.settled;
    },
    markUpstreamProduced: (chars = 0) => {
      callRes.markProduced(chars);
    },
    markSent: () => {
      callRes.markSent();
    },
    recordUsage: async (tokensIn: number, tokensOut: number, opts?: { model?: string; fn?: string }) => {
      await callRes.recordUsage(tokensIn, tokensOut, opts);
    },
    settle: async (reason: SettleReason, usage?: CallReservationUsage) => {
      await callRes.settle(reason, usage);
    },
  };
}

async function streamOpenRouterReasoning(
  res: ServerResponse,
  uid: string,
  model: string,
  system: string,
  messages: Array<{ role: string; content: string }>,
  isInternalCall: boolean,
  reservation: GlobalReservation | null,
  chargedDay: string,
  estimatedInputTokens?: number,
  answerAudit?: (answer: string) => TurnAudit | null,
  replyLang: ReplyLanguage = 'ru',
): Promise<void> {
  const startedAt = Date.now();
  const settlement = createSettlement(uid, isInternalCall, reservation, chargedDay, estimatedInputTokens, 'reasoning');

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    await settlement.settle('failed');
    console.error('OPENROUTER_API_KEY not set');
    sendError(res, 500, 'INTERNAL');
    return;
  }
  const controller = new AbortController();
  // DY9-10 (дейлик 29.10): уход клиента слушаем с самого начала — самое долгое
  // окно хода мысли это ожидание заголовков провайдера (десятки секунд), и
  // подписка после writeHead его не видела: слот рассуждений списывался.
  // settle идемпотентен — поздний settle('done') возврат не отменит.
  let clientClosed = false;
  res.on('close', () => {
    clientClosed = true;
    controller.abort();
    void settlement.settle('closed').catch((e) => console.error('[chat] settle on close', safeErrorShape(e)));
  });
  // DR-8: срок поднят тем же флагом, что и в обычной ветке, — иначе «deadline»
  // в журнале неотличим от «провайдер сам закончил».
  let timedOut = false;
  const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, 120_000);
  // Дейлик 09.12 Н-6: отказ поставщика до ответа тоже пишет `[chat-end]` — иначе доля
  // provider_error не видела отказов рассуждений (обычная ветка пишет с 07.12).
  const endChat = chatEndRecorder(startedAt);
  const endEarly = () => endChat({ clientClosed, providerError: true, timedOut, providerFinish: null, outTokens: 0, maxTokens: REASONING_MAX_TOKENS, audit: null });
  // M-1 (ревью): клиент ушёл раньше, чем повесили обработчик `close`, — поставщику
  // ничего не шлём, возврат честный. После отправки обрыв ловит `close` (лимит возвратов).
  if (res.destroyed || clientClosed) { clearTimeout(timeoutId); await settlement.settle('closed'); return; }
  let upstream: Response;
  try {
    settlement.markSent();
    upstream = await fetch(`${AI_BASE_URL}/chat/completions`, {
      signal: controller.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, ...messages],
        stream: true,
        max_tokens: REASONING_MAX_TOKENS,
        ...(providerRouting ? { provider: providerRouting } : {}),
        reasoning: { effort: CHAT_REASONING_EFFORT },
        stream_options: { include_usage: true },
      }),
    });
  } catch (err) {
    clearTimeout(timeoutId);
    // DY9-10: запрос оборвали мы сами — человек ушёл; слот уже возвращён в close.
    if (clientClosed) return;
    console.error('[api/chat] upstream request failed:', safeErrorShape(err));
    await settlement.settle('failed');
    endEarly();
    sendError(res, 504, 'UPSTREAM_TIMEOUT', 'AI provider did not respond in time.');
    return;
  }

  if (!upstream.ok || !upstream.body) {
    // W-4: тело ошибки не читается вовсе — провайдеры кладут в него эхо запроса,
    // то есть текст заметки.
    console.error('[api/chat] reasoning upstream returned error:', safeErrorShape(undefined, upstream.status));
    // Н-5: тело 4xx читается только ради слова «квота» и тут же забывается (W-4: не в журнал).
    // Дейлик 09.12-2 (Н-3): под тем же сроком 120 с — заголовки без тела не держат запрос.
    const responseBody = upstream.status >= 400 && upstream.status < 500 ? await upstream.text().catch(() => '') : '';
    clearTimeout(timeoutId);
    await settlement.settle('failed');
    endEarly();
    sendError(res, 502, upstreamFailureCode({ statusCode: upstream.status, responseBody }), 'AI provider returned an error.');
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
  });
  trackLiveStream(res, () => controller.abort());

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let wroteReasoningHeader = false;
  let wroteAnswerHeader = false;
  let tokensIn = 0;
  let tokensOut = 0;
  let contentAccum = '';
  let sawNativeReasoning = false;
  // MD-2: ответ хода в канале content — то, с чем сверяются счётчики `[chat-end]`.
  // Накоплен в памяти этого запроса и в журнал не попадает вовсе (печатается
  // только форма: булевы и число).
  let answerText = '';
  // DR-8: причина, по которой ход кончился. Только перечисление и размеры.
  let providerFinish: string | null = null;

  // Клиент ушёл до первого байта содержимого — слот не использован, возвращаем
  // его. AG-VERIFY-2 (находка 1, замер на проде 2026-08-23): флаг раньше
  // поднимался при первом куске ОТ ПОСТАВЩИКА — гонка между RST клиента и
  // первым токеном модели решалась в пользу списания, хотя комментарий
  // обещал гарантию. Теперь флаг означает ровно то, что написано: байт
  // реально поставлен в сокет ДО разрыва; запись в мёртвый сокет слот не
  // спасает. Гарантия действует на VPS: res.on('close') ненадёжен на
  // serverless-edge.
  // Запись в мёртвый сокет бессмысленна — не делаем её вовсе (AG-VERIFY-2).
  // Гарантия действует на VPS: res.on('close') ненадёжен на serverless-edge.
  const write = (s: string) => {
    if (!res.destroyed && !res.writableEnded) res.write(s);
  };
  let sawUpstreamChunk = false;

  let streamFailed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const decoded = decoder.decode(value, { stream: true });
      // Кадр от поставщика пришёл — значит токены выданы, и глобальный резерв
      // за них не возвращается (AG-BILL-1). Объём считается НЕ здесь: сырой
      // кадр SSE — это полсотни символов обёртки на пару символов текста, и по
      // нему любой порог проскакивает мгновенно. Считается ниже, по разобранным
      // delta.content и delta.reasoning.
      settlement.markUpstreamProduced(0);
      sawUpstreamChunk = true;
      buffer += decoded;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let chunk: OrChunk;
        try { chunk = JSON.parse(data) as OrChunk; } catch { continue; }
        if (chunk.error) {
          console.error('[api/chat] reasoning upstream returned chunk error:', safeErrorShape(chunk.error, upstream.status));
          streamFailed = true;
          break;
        }
        if (chunk.usage) {
          tokensIn = chunk.usage.prompt_tokens ?? tokensIn;
          tokensOut = chunk.usage.completion_tokens ?? tokensOut;
        }
        const finish = chunk.choices?.[0]?.finish_reason;
        if (finish) providerFinish = finish;
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        const content = delta.content;
        if (content) answerText += content;
        settlement.markUpstreamProduced((reasoning?.length ?? 0) + (content?.length ?? 0));
        if (reasoning) {
          sawNativeReasoning = true;
          if (!wroteReasoningHeader) { write('ХОД МЫСЛИ:\n'); wroteReasoningHeader = true; }
          write(reasoning);
        }
        if (content) {
          if (sawNativeReasoning) {
            if (!wroteAnswerHeader) {
              if (wroteReasoningHeader) write('\n\nОТВЕТ:\n');
              wroteAnswerHeader = true;
            }
            write(content);
          } else {
            contentAccum += content;
            const answerMarkerRe = /^ОТВЕТ:\s*$/im;
            const markerMatch = contentAccum.match(answerMarkerRe);
            if (markerMatch && !wroteAnswerHeader) {
              const markerIdx = markerMatch.index ?? 0;
              const beforeMarker = contentAccum.slice(0, markerIdx).trim();
              const afterMarker = contentAccum.slice(markerIdx).replace(answerMarkerRe, '').trim();
              if (beforeMarker) {
                if (!wroteReasoningHeader) { write('ХОД МЫСЛИ:\n'); wroteReasoningHeader = true; }
                write(beforeMarker);
              }
              if (!wroteAnswerHeader) {
                if (wroteReasoningHeader) write('\n\nОТВЕТ:\n');
                wroteAnswerHeader = true;
              }
              write(afterMarker);
            } else if (!wroteAnswerHeader) {
              if (contentAccum.length > 2000 && !wroteReasoningHeader) {
                if (!wroteAnswerHeader) {
                  wroteAnswerHeader = true;
                }
                write(contentAccum);
                contentAccum = '';
              }
            } else {
              write(content);
            }
          }
        }
      }
    }
  } catch (streamErr) {
    console.error('[api/chat] stream read failed:', safeErrorShape(streamErr));
    streamFailed = true;
  }

  if (contentAccum && !wroteAnswerHeader) {
    if (wroteReasoningHeader) { write('\n\nОТВЕТ:\n'); }
    wroteAnswerHeader = true;
    write(contentAccum);
  }

  if (streamFailed && sawUpstreamChunk) write(STREAM_BROKEN_NOTE);
  // DL-19: ответ упёрся в потолок. Без ответа (весь потолок ушёл на ход мысли)
  // пометку не ставим — у клиента для этого своё сообщение.
  else if (!clientClosed && answerText && answerHitLimit({ providerFinish, outTokens: tokensOut, maxTokens: REASONING_MAX_TOKENS })) write(answerCutNote(replyLang));

  // AUDIT-L3: settle() with measured tokens handles single usage recording and reconciliation.
  await settlement.settle(streamFailed ? 'failed' : 'done', { tokensIn, tokensOut, model });

  // If settle() did not record usage (e.g. client disconnect raced ahead of stream
  // tokens before settle could see them), recordUsage() acts as a fallback.
  // The usageRecorded latch in aiPolicy guarantees this can never write twice.
  if ((!streamFailed || sawUpstreamChunk) && !settlement.usageRecorded && (tokensIn > 0 || tokensOut > 0)) {
    try {
      await settlement.recordUsage(tokensIn, tokensOut, { model, fn: 'chat-stream' });
    } catch (e) {
      console.error('[api/chat] usage record failed:', safeErrorShape(e));
    }
  }
  // DR-8: одна строка на ход, ДО res.end(): end() эмитит 'close', и после него
  // штатный конец выглядел бы как уход клиента.
  endChat({
    clientClosed,
    serverRestart: restartedStreams.has(res),
    providerError: streamFailed,
    timedOut,
    providerFinish,
    outTokens: tokensOut,
    maxTokens: REASONING_MAX_TOKENS,
    audit: answerAudit?.(answerText) ?? null,
  });
  res.end();
}

const inputSchema = chatInputSchema;

export async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED');
    return;
  }

  const session = await requireSession(req);
  if (!session || !session.uid) {
    sendError(res, 401, 'AUTH_REQUIRED');
    return;
  }
  const uid = session.uid;

  // AUD-2: согласие проверяется здесь, а не в браузере — клиентский гейт
  // обходится прямым запросом, а именно этим путём и идёт основной чат.
  const consent = await postgresAiContext.getAiConsent(uid);
  if (consent.error === 'unavailable') {
    sendError(res, 503, 'SERVICE_UNAVAILABLE', 'Database temporarily unavailable.');
    return;
  }
  if (!consent.granted) {
    sendError(res, 403, 'AI_CONSENT_REQUIRED');
    return;
  }

  let body: unknown;
  try {
    const raw = await readBody(req);
    body = raw ? JSON.parse(raw) : {};
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      // R4-051: Connection: close — сокет закрывается после ответа.
      sendError(res, 413, 'PAYLOAD_TOO_LARGE', undefined, { Connection: 'close' });
    return;
    }
    sendError(res, 400, 'BAD_REQUEST');
    return;
  }

  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) {
    sendError(res, 400, 'BAD_REQUEST');
    return;
  }

  let isInternalCall = false;
  try {
    const policyResult = validateInternalCallRestrictions({
      callType: parsed.data.callType,
      personaId: parsed.data.personaId,
      reasoning: parsed.data.reasoning,
      documentContent: parsed.data.documentContent,
      userPortrait: parsed.data.userPortrait,
      customSystemPrompt: parsed.data.customSystemPrompt,
      messages: parsed.data.messages,
    });
    isInternalCall = policyResult.isInternal;
  } catch {
    sendError(res, 400, 'BAD_REQUEST');
    return;
  }

  let callRes: CallReservation;
  try {
    callRes = await acquireChatReservation(postgresAiContext, uid, isInternalCall, parsed.data.reasoning ?? undefined);
  } catch (err) {
    if (err instanceof AiError) {
      await attachQuotaHeaders(res, uid);
      if (err.code === 'resource-exhausted') {
        if (err.message.includes('Too many requests')) {
          const retryAfterSec = (err as unknown as { retryAfterSec?: number }).retryAfterSec;
          if (retryAfterSec) {
            res.setHeader('Retry-After', String(retryAfterSec));
          }
          sendError(res, 429, 'RATE_LIMIT');
          return;
        }
        if (err.message.includes('Reasoning limit reached')) {
          sendError(res, 429, 'REASONING_LIMIT');
          return;
        }
        sendError(res, 429, 'DAILY_LIMIT');
        return;
      }
      if (err.code === 'unavailable') {
        sendError(res, 503, 'SERVICE_UNAVAILABLE', err.message);
        return;
      }
      if (err.code === 'unauthenticated') {
        sendError(res, 401, 'UNAUTHENTICATED', err.message);
        return;
      }
    }
    throw err;
  }
  await attachQuotaHeaders(res, uid);
  const chargedDay = callRes.day;

  const maxOutputTokens = getMaxTokens(isInternalCall, parsed.data.reasoning, parsed.data.callType, parsed.data.responseLength,
    !isInternalCall && isLongNoteTurn(parsed.data));
  // AUD-19 & FU-4: в резерв закладываем и вход — длинная заметка стоит токенов так же,
  // как ответ; иначе потолок защищал меньше, чем обещал.
  // Составная квота: allowance = maxOutputTokens + inputEstimate.
  // inputEstimate сохраняется в резервации, чтобы при abort вернуть неизрасходованный остаток,
  // честно списав реально потраченные провайдером входные токены.
  // X-3: считается ровно тот текст, что уйдёт провайдеру. Системный промпт
  // собирает сервер (персона + guard'ы + «недавнее» в блоках), поэтому он
  // оценивается собранным, а не по полям запроса: ход «привет» резервировал
  // ~1 065 токена против 2 997 списанных, то есть глобальный котёл недооценивался
  // втрое. Заметка, портрет и память уже внутри этого промпта — отдельно их не
  // считаем, иначе резерв удваивается.
  const { personaId, customSystemPrompt, messages, reasoning } = parsed.data;
  // DUP-2: Single shared prompt options builder.
  const basePromptParams = assembleChatPromptParams(parsed.data);
  const INTERNAL_SYSTEM_PROMPT = 'Ты — служебная функция приложения для дневника. Выполни ровно то, что просят, без пояснений.';
  const systemPrompt = isInternalCall
    ? (customSystemPrompt ? `${INTERNAL_SYSTEM_PROMPT}\n\n${customSystemPrompt}` : INTERNAL_SYSTEM_PROMPT)
    : buildChatSystemPrompt({
        ...basePromptParams,
        // «без хода мысли» относится только к пути с выключенным рассуждением.
        reasoning: reasoning === true,
      });
  // DLG-Q4 (Fable T-7 + T-19): реплика на латинице при русском архиве просит
  // подсказку языка у последней реплики — иначе модель отвечает по-русски 0 из 6.
  // Подсказка живёт только в запросе провайдеру, в хранимый диалог не едет.
  // Служебным вызовам не ставится: у них другой системный промпт и другой смысл.
  const sanitizedMessages = messages.map(m => ({ role: m.role, content: sanitizeAiInputShared(m.content) }));
  // MD-3 + DY7-7: чем клиент сверяет цитаты ответа — то же собрание через ту же
  // функцию (`quoteMaterialsText`), что в useAIChat. Реплики берутся до
  // санитайза, как и на клиенте: санитайз снимает управляющие маркеры, а не текст цитат.
  const quoteMaterials = quoteMaterialsText({
    strict: parsed.data.noteScope?.mode === 'note',
    documentContent: parsed.data.documentContent,
    memoryContext: parsed.data.memoryContext,
    humanTurns: messages.filter(m => m.role === 'user').map(m => m.content),
  });
  // К28-2: строка итога легла в ход — значит, она есть в собранном промпте (все
  // условия — кризис, шаг ТА, характер — уже учтены сборкой). Одно место на оба
  // пути ответа: обычный и с рассуждением берут аудит отсюда.
  const summaryShown = systemPrompt.includes(SUMMARY_TURN_LINE);
  const answerAudit = (answer: string): TurnAudit | null => {
    const audit = auditAnswer(
      answer, parsed.data.documentContent, quoteMaterials, messages.filter(m => m.role === 'assistant').map(m => m.content),
      parsed.data.authorGender,
    );
    // К39-1: у ТА — названа ли часть (держится ли язык голосов по ходу разговора).
    const ta = personaId === 'ta' ? { ta_part: taPartNamed(answer) } : null;
    // Разбор 09.12: ответ на другой форме обращения, чем решено кодом. Только число.
    const addr = audit && personaId !== 'editor' && basePromptParams.addressForm ? { address_mismatch: countAddressMismatch(answer, basePromptParams.addressForm) } : null;
    if (!summaryShown && !ta && !addr) return audit;
    return { ...(audit ?? {}), ...(ta ?? {}), ...(addr ?? {}), ...(summaryShown ? { summary: summaryChecked(answer) ? 'ok' as const : 'miss' as const } : {}) };
  };
  const lastUserText = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  const replyLang: ReplyLanguage = !isInternalCall && needsEnglishNudge(questionPart(lastUserText)) ? 'en' : 'ru';
  const providerRequest = reasoning === true
    ? withReasoningLanguage(systemPrompt, sanitizedMessages, replyLang)
    : { system: systemPrompt, messages: withEnglishNudge(sanitizedMessages, replyLang) };
  const providerMessages = providerRequest.messages;

  // A-4: из чего собран ход — только размеры, ни одного символа содержимого.
  logChatShape({
    personaId,
    noteScope: parsed.data.noteScope,
    crisis: parsed.data.crisis,
    reasoning,
    messages: providerMessages,
    documentContent: parsed.data.documentContent,
    userPortrait: parsed.data.userPortrait,
    memoryContext: parsed.data.memoryContext,
    hypoStats: parsed.data.hypoStats,
    responseLength: parsed.data.responseLength,
    system: providerRequest.system,
  });

  // X-3: резерв считается уже по итоговому тексту — с подсказкой языка, иначе
  // недооценка ровно на неё.
  const inputEstimate = estimateInputTokens([providerRequest.system, ...providerMessages.map(m => m.content)]);
  const reservation = await postgresAiContext.tryReserveGlobalRequest(maxOutputTokens + inputEstimate);
  if (reservation && 'error' in reservation) {
    await callRes.settle('failed');
    sendError(res, 503, 'SERVICE_UNAVAILABLE', 'Database temporarily unavailable.');
    return;
  }
  if (!reservation) {
    await callRes.settle('failed');
    sendError(res, 429, 'GLOBAL_LIMIT');
    return;
  }
  callRes.attachGlobalReservation(reservation, inputEstimate);

  // Injection guards (AUDIT-MH8: direct instructions only; note-derived fields are fenced and sanitized)
  try {
    assertNoSystemPromptInjection({
      messages,
      customSystemPrompt,
      personaId,
    });
  } catch (e) {
    await callRes.settle('failed');
    // X-2: у отказа по формулировке реплики свой код. Общий «BAD_REQUEST» клиент
    // читал как сбой сервиса и показывал «Попробуй позже», хотя повтор той же
    // реплики даёт ровно тот же отказ.
    sendError(res, 400, e instanceof AiError && e.code === 'DISALLOWED_PHRASE' ? 'DISALLOWED_PHRASE' : 'BAD_REQUEST');
    return;
  }

  let fellBack = false;
  const [activeModel, chatModel] = await Promise.all([getActiveModel(isInternalCall), getChatModel(isInternalCall, () => { fellBack = true; })]);
  // DR-8: отсчёт длительности хода — отсюда, где начинается обращение к поставщику.
  const startedAt = Date.now();

  if (reasoning) {
    // AG-MEM-1: reasoning is provider-side (`reasoning: { effort: CHAT_REASONING_EFFORT }`
    // in streamOpenRouterReasoning). reasoning: true keeps the «без хода мысли»
    // line out of this prompt — that line is for the reasoning-off path only.
    // X-3: сам промпт собран до резерва (с `reasoning: true`), здесь лишь
    // правило о языке рассуждений.
    await streamOpenRouterReasoning(res, uid, activeModel, providerRequest.system, providerMessages, isInternalCall, reservation, chargedDay, inputEstimate, answerAudit, replyLang);
    return;
  }

  const settlement = createSettlement(uid, isInternalCall, reservation, chargedDay, inputEstimate, 'chat');
  const controller = new AbortController();
  // DA-18: свой срок и у этого пути (у рассуждений — 120 с выше); раньше спасал
  // только proxy_read_timeout nginx.
  let timedOut = false;
  const deadlineId = setTimeout(() => { timedOut = true; controller.abort(); }, 150_000);
  // DR-8: причина окончания хода — только перечисление и размеры.
  const endChat = chatEndRecorder(startedAt);
  let clientClosed = false;
  let tokensOut = 0;
  let providerFinish: string | null = null;
  // MD-2: то же, что видит человек, — для счётчиков `[chat-end]`. В журнал идёт
  // только форма ответа (см. answerAudit), накопленное живёт до конца запроса.
  let answerText = '';

  // Уход клиента: обрываем запрос к поставщику (иначе он досчитывает ответ,
  // который никто не прочитает) и возвращаем слот.
  res.on('close', () => {
    clientClosed = true;
    clearTimeout(deadlineId);
    controller.abort();
    void settlement.settle('closed').catch((e) => console.error('[chat] settle on close', safeErrorShape(e)));
  });

  let streamErrorOccurred: unknown = null;
  let brokenNoted = false;
  // DR-8: сигналы на момент окончания хода; recorder печатает ровно одну строку,
  // поэтому вызывать его можно в каждой точке выхода.
  const endSignals = (): ChatEndSignals => ({
    clientClosed,
    serverRestart: restartedStreams.has(res),
    providerError: streamErrorOccurred !== null,
    timedOut,
    providerFinish,
    outTokens: tokensOut,
    maxTokens: maxOutputTokens,
    audit: answerAudit(answerText),
  });
  // M-1 (ревью): см. ветку рассуждений — ушедшему клиенту поставщика не зовём.
  if (res.destroyed || clientClosed) { clearTimeout(deadlineId); await settlement.settle('closed'); return; }
  settlement.markSent();
  const result = streamText({
    model: chatModel,
    system: providerRequest.system,
    messages: providerMessages,
    maxOutputTokens,
    abortSignal: controller.signal,
    providerOptions: { openai: { reasoningEffort: 'none' } },
    // Поставщик что-то выдал — это НЕ то же, что «байт дошёл до клиента».
    // Выданные токены потрачены и из глобального резерва не возвращаются.
    onChunk: (ev) => {
      const delta = (ev as { chunk?: { text?: string } }).chunk?.text ?? '';
      settlement.markUpstreamProduced(delta.length);
    },
    onFinish: async ({ totalUsage }) => {
      tokensOut = totalUsage?.outputTokens ?? tokensOut;
      await settlement.settle('done', {
        tokensIn: totalUsage?.inputTokens ?? 0,
        tokensOut,
        // Аудит 03.12 обл. 5 Н-2: ход мог ответить запасной моделью (chatSlowFallback) —
        // в учёт идёт та, что ответила, нашим slug (учёт группируется по slug).
        model: fellBack ? CHAT_FALLBACK_MODEL : activeModel,
      });
    },
    onError: async ({ error }) => {
      streamErrorOccurred = error;
      // Монитор (E-8) считает «streamText failed» только у обрыва посреди ответа:
      // отказ до заголовков уходит 502 и уже посчитан по [api-5xx] (ревью 0.11.2).
      // Аудит 03.12 обл. 5 Н-4: SDK зовёт onError с событием `{ error }` — печатаем саму ошибку.
      console.error(res.headersSent ? '[api/chat] streamText failed:' : '[api/chat] provider failed before response:', safeErrorShape(error));
      await settlement.settle('failed');
      if (!res.headersSent) {
        // Дейлик 07.12: строка хода — ДО ответа, как в catch ниже (DR-8): end() эмитит
        // 'close', и отказ поставщика записывался бы уходом клиента.
        endChat(endSignals());
        sendError(res, 502, upstreamFailureCode(error), 'AI provider failed before response started');
      }
    },
  });

/** DL-19: причина конца хода от SDK (`finishReason`); нет причины — null. */
async function providerFinishOf(result: { finishReason?: PromiseLike<string> }): Promise<string | null> {
  // ponytail: SDK отдаёт причину вместе с концом textStream; секунда — страховка от зависания.
  let stop = () => {};
  const timeout = new Promise<undefined>(r => { const t = setTimeout(r, 1_000); stop = () => clearTimeout(t); });
  try {
    return (await Promise.race([result.finishReason, timeout])) ?? null;
  } catch {
    return null;
  } finally {
    stop();
  }
}

function waitForNextOrAbort<T>(
  iterator: AsyncIterator<T>,
  signal: AbortSignal,
): Promise<IteratorResult<T>> {
  if (signal.aborted) {
    return Promise.resolve({ done: true, value: undefined });
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      resolve({ done: true, value: undefined });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    iterator.next().then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

  // The SDK's type says textStream is always present (AsyncIterableStream<string>,
  // not optional), but several existing test mocks return a bare
  // { pipeTextStreamToResponse } shape without it — keep the runtime check.
  // eslint-disable-next-line @typescript-eslint/strict-boolean-expressions -- see comment above
  if (result.textStream) {
    const iterator = result.textStream[Symbol.asyncIterator]();
    let firstResult: IteratorResult<string>;
    try {
      firstResult = await waitForNextOrAbort(iterator, controller.signal);
    } catch (err) {
      console.error('[api/chat] provider failed before response started:', safeErrorShape(err));
      // Дейлик 07.12: отказ, пришедший броском потока, — тоже отказ поставщика в строке хода.
      streamErrorOccurred ??= err ?? new Error('stream failed');
      await settlement.settle('failed');
      // DR-8: строка пишется ДО sendError — end() в составе ответа эмитит 'close',
      // и штатный отказ провайдера был бы записан как уход клиента.
      endChat(endSignals());
      if (!res.headersSent) {
        sendError(res, 502, upstreamFailureCode(err), 'AI provider failed before response started');
      }
      return;
    }

    if (controller.signal.aborted || res.destroyed) {
      // R7Q-017: сюда приходит и дедлайн в 150 с (`timedOut`), и уход клиента
      // (который уже закрыл расчёт в `res.on('close')`). Прежний `return` без
      // settle оставлял дневной слот списанным, резерв `ai_global_daily` —
      // занятым (до конца дня, и он общий: другие пользователи упираются в 429
      // раньше), а браузер висел до proxy_read_timeout nginx: заголовков нет,
      // ответа нет. `settle` защёлкнут, поэтому повторный вызов после 'close'
      // ничего не удваивает.
      await settlement.settle('failed');
      endChat(endSignals());
      if (!res.headersSent) {
        sendError(res, 504, 'UPSTREAM_TIMEOUT', 'AI provider did not start answering in time');
      } else if (!res.writableEnded) {
        res.end();
      }
      return;
    }

    if (streamErrorOccurred || settlement.settled) {
      endChat(endSignals());
      if (!res.headersSent) {
        sendError(res, 502, upstreamFailureCode(streamErrorOccurred), 'AI provider failed before response started');
      }
      return;
    }

    if (firstResult.done) {
      endChat(endSignals());
      if (!res.headersSent) {
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        });
        res.end();
      }
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    });
    trackLiveStream(res, () => controller.abort());

    if (firstResult.value && !res.destroyed) {
      answerText += firstResult.value;
      res.write(firstResult.value);
    }

    try {
      while (!controller.signal.aborted && !res.destroyed) {
        const { done, value } = await waitForNextOrAbort(iterator, controller.signal);
        if (done || controller.signal.aborted || res.destroyed) break;
        if (value && !res.destroyed) {
          answerText += value;
          const canContinue = res.write(value);
          if (!canContinue && !res.destroyed) {
            // Клиент ушёл, не дочитав, — 'drain' не придёт никогда; ждём и 'close'.
            await new Promise<void>((resolve) => {
              res.once('drain', resolve);
              res.once('close', resolve);
            });
          }
        }
      }
      // DL-19: поток кончился штатно, но на потолке вывода — пометка в конце.
      // DY7-8: то же правило, что у рассуждений и журнала (answerHitLimit).
      if (!controller.signal.aborted && !res.destroyed && answerText) {
        providerFinish = await providerFinishOf(result);
        if (answerHitLimit({ providerFinish, outTokens: tokensOut, maxTokens: maxOutputTokens })) res.write(answerCutNote(replyLang));
      }
    } catch (streamErr) {
      console.error('[api/chat] stream read failed mid-stream:', safeErrorShape(streamErr));
      if (!res.destroyed && !controller.signal.aborted) { res.write(STREAM_BROKEN_NOTE); brokenNoted = true; }
    } finally {
      clearTimeout(deadlineId);
      // Аудит 03.12 обл. 5 Н-1: ошибка поставщика посреди потока приходит в onError,
      // а textStream кончается штатно — пометка нужна и здесь, как в ветке рассуждений.
      if ((timedOut || streamErrorOccurred !== null) && !brokenNoted && !res.destroyed && !res.writableEnded) res.write(STREAM_BROKEN_NOTE);
      // DR-8: до res.end(): end() эмитит 'close', и штатный конец стал бы уходом.
      endChat(endSignals());
      if (!res.writableEnded) {
        res.end();
      }
    }
  } else {
    try {
      await Promise.resolve(result.pipeTextStreamToResponse(res));
    } catch (streamErr) {
      console.error('[api/chat] pipe failed:', safeErrorShape(streamErr));
      await settlement.settle('failed');
      endChat(endSignals());
      if (!res.headersSent) sendError(res, 500, 'STREAM_FAILED');
      return;
    }
    endChat(endSignals());
  }
}
