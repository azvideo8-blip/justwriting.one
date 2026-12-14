import { getLocalDb } from '../../../core/storage/localDb';
import { getPortraitEpoch, markPortraitBuiltHere } from '../../../core/ai/portraitEpoch';
import { cloudSyncEnabled } from '../../../core/sync/cloudSyncEnabled';
import { SYSTEM_TASK_PROMPTS, portraitPromptsVersion } from '../../../shared/ai/systemTaskPrompts';
import { AIService } from './AIService';
import { getCurrentUser } from '../../../core/auth';
import { DataProvider } from '../../../core/data';
import { maybeEncrypt, maybeDecrypt } from '../../../core/crypto/cryptoHelpers';
import { CloudSyncService } from '../../../core/services/CloudSyncService';
import { LocalVersionService } from '../../../core/services/LocalVersionService';
import { analyzeWritingStyle } from '../utils/styleAnalyzer';
import { isExcludedFromAI } from '../utils/isExcludedFromAI';
import { loadVisibleNoteKeys } from '../utils/retrieval/docSnapshot';
import { AIProfileFacetService } from './AIProfileFacetService';
import { dropDeadDialogueMemories, usableMemories } from './AIChatMemoryService';
import { sourcesStillVisible } from '../utils/sourcesStillVisible';
import { AIBackgroundBudget } from './AIBackgroundBudget';
import { reportError } from '../../../shared/errors/reportError';
import { LocalStoreSyncService } from '../../../core/services/LocalStoreSyncService';

import type { CallAiOptions } from '../../../core/ai/callAi';

/** Потолок данных раздела портрета: сообщение ≤ 50 000 знаков вместе с заголовком,
 *  метриками стиля и просьбой о формате. */
const PORTRAIT_INPUT_MAX = 40_000;

/**
 * Кэш портрета в localStorage — ПРИВЯЗАН К АККАУНТУ.
 *
 * Раньше ключ был общий (`ai_user_portrait`), и это давало две беды сразу.
 * Выход из аккаунта чистит IndexedDB и ключи, помеченные uid'ом, — общий ключ
 * не попадал ни туда, ни туда, поэтому портрет со специальными категориями
 * (интимная жизнь, семья, имена третьих лиц) оставался в браузере открытым
 * текстом после «стереть всё с этого компьютера». А `getPortrait` читает
 * localStorage вторым шагом, когда в IndexedDB пусто, — то есть СЛЕДУЮЩИЙ
 * человек, вошедший в этом браузере, получал чужой портрет в подсказку на
 * каждом ходу чата.
 */
export function portraitCacheKey(uid: string | null | undefined): string {
  return uid ? `ai_user_portrait_${uid}` : 'ai_user_portrait_guest';
}

/** Ключ до привязки к аккаунту. Читается один раз — чтобы стереть. */
const LEGACY_PORTRAIT_LS_KEY = 'ai_user_portrait';
/**
 * Кэш разделов портрета — вторая копия того же текста, и та же беда, что была
 * у самого портрета: под общим ключом он переживал выход из аккаунта. Помечен
 * аккаунтом по той же причине.
 */
function sectionsCacheKey(uid: string | null | undefined): string {
  return uid ? `ai_portrait_sections_${uid}` : 'ai_portrait_sections_guest';
}
const LEGACY_SECTIONS_CACHE_KEY = 'ai_portrait_sections';

interface PortraitSectionCache {
  content: string;
  hash: string;
}

interface PortraitCacheData {
  themes?: PortraitSectionCache;
  emotional_patterns?: PortraitSectionCache;
  strengths?: PortraitSectionCache;
  growth?: PortraitSectionCache;
  communication_prefs?: PortraitSectionCache;
}

async function sha256Hex(str: string): Promise<string> {
  try {
    const msgUint8 = new TextEncoder().encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // Fallback if crypto is missing (e.g. non-secure origin)
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash |= 0;
    }
    return String(hash);
  }
}

export const AIProfileService = {
  /**
   * `staleSections`: хоть один раздел взят из кэша, собранного по прежним
   * промптам (лимит фона кончился или вызов упал). Такой портрет не помечается
   * текущей версией — иначе строка «собран по прежним правилам» пропала бы, а
   * старый текст остался (ревью 0.9.39).
   */
  // true — лёг на устройство. Только в облаке — false: читатель берёт копию устройства
  // первой, и после перезагрузки виден прежний портрет.
  async savePortrait(portraitMarkdown: string, opts: { staleSections?: boolean } = {}): Promise<boolean> {
    let saved = false;
    // Ревью 0.11.30: уборка после скрытия заметки чистит и облачную колонку. Запись,
    // начатая до неё, не должна прийти в облако после очистки — эпоха сверяется
    // прямо перед записью.
    const epochAtSave = getPortraitEpoch();
    // Полное хранилище не должно ронять собранный (платный) портрет: это только кэш.
    try { localStorage.setItem(portraitCacheKey(getCurrentUser()?.uid), portraitMarkdown); } catch { /* намеренно: кэш */ }

    try {
      const db = await getLocalDb();
      const allSummaries = await db.getAll('aiSummaries');
      const generatedAtDelta = allSummaries.length;
      const builtAt = Date.now();
      // Аудит 13.12 (Н-4): уборка прошла, пока читали сводки, — портрет не возвращается
      // ни сюда, ни (через очередь) в облако. Проверка и put — в одном такте: удаление
      // уборки встанет в IndexedDB после этой записи.
      if (getPortraitEpoch() !== epochAtSave) return false;
      await db.put('aiPortrait', {
        id: 'singleton',
        portrait: portraitMarkdown,
        updatedAt: builtAt,
        generatedAtDelta,
        // PX-3: версия промптов, по которым собран портрет. Без неё нельзя
        // отличить портрет прежних правил от текущего — а перегенерация идёт
        // только по нажатию человека.
        ...(opts.staleSections ? {} : { promptVersion: portraitPromptsVersion() }),
      });
      saved = true;
      // EC-12 (Г-3): «собран здесь» — уборка после скрытия сверяет по ней, а не часы
      // устройства-автора с часами этого устройства.
      markPortraitBuiltHere(getCurrentUser()?.uid, builtAt);
      LocalStoreSyncService.scheduleStoreSync('aiPortrait', 'singleton');
    } catch (e) {
      reportError(e, { action: 'ai_portrait_save_local' });
    }

    const uid = getCurrentUser()?.uid;
    // EA-17: при выключенной синхронизации портрет остаётся на устройстве.
    if (uid && cloudSyncEnabled(uid)) {
      try {
        const encrypted = await maybeEncrypt(
          { aiPortrait: portraitMarkdown },
          ['aiPortrait'],
          [],
          uid,
        );
        if (getPortraitEpoch() !== epochAtSave) return false;
        await DataProvider.updateProfile(uid, encrypted);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('ENCRYPT_REQUIRED')) {
          if (import.meta.env.DEV) console.warn('[AIProfileService] Cloud save skipped: E2E locked. Portrait saved locally.');
          return saved;
        }
        
        try {
          const db = await getLocalDb();
          const existing = await db.getAll('syncQueue');
          const hasPortrait = (existing ?? []).some(item => item.type === 'portrait' && item.documentId === uid);
          if (!hasPortrait) {
            await db.put('syncQueue', {
              id: `portrait_${uid}_${Date.now()}`,
              documentId: uid,
              type: 'portrait' as const,
              createdAt: Date.now(),
              ownerId: uid,
            });
          }
        } catch (queueErr) {
          console.error('[AIProfileService] Failed to add portrait task to syncQueue:', queueErr);
        }
      }
    }
    return saved;
  },

  async syncPortraitToCloud(userId: string): Promise<void> {
    return CloudSyncService.syncPortraitToCloud(userId);
  },

  async getPortrait(): Promise<string | null> {
    const uid = getCurrentUser()?.uid;
    const cacheKey = portraitCacheKey(uid);

    // Общий ключ прошлых сборок уносится при первом же чтении: он мог остаться
    // от другого человека, и подставлять его в подсказку нельзя.
    try {
      localStorage.removeItem(LEGACY_PORTRAIT_LS_KEY);
    } catch { /* ignore */ }

    // NB-12: отказ чтения — не «портрет не создан»: вызывающий показывает
    // состояние error (LoadState), а не пустой экран. Отказ летит наружу как есть.
    const db = await getLocalDb();
    const cached = await db.get('aiPortrait', 'singleton');
    if (cached?.portrait) {
      // Кэш — попутно: полное хранилище не должно ронять чтение портрета (ход чата).
      try { localStorage.setItem(cacheKey, cached.portrait); } catch { /* намеренно: только кэш */ }
      return cached.portrait;
    }

    const local = localStorage.getItem(cacheKey);
    if (local) return local;

    if (uid) {
      try {
        const profile = await DataProvider.getProfile(uid);
        if (profile && profile.aiPortrait) {
          const decrypted = await maybeDecrypt(profile, ['aiPortrait'], []);
          const portrait = typeof decrypted.aiPortrait === 'string' ? decrypted.aiPortrait : '';
          try { localStorage.setItem(cacheKey, portrait); } catch { /* намеренно: только кэш */ }
          return portrait;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.includes('LOCKED') || msg.includes('session key not available')) {
          // Сейф заперт — «не прочитали», а не «портрета нет».
          if (import.meta.env.DEV) console.warn('[AIProfileService] Cloud fetch skipped: E2E locked.');
        }
        throw e;
      }
    }
    return null;
  },

  /**
   * PX-3: устаревшим считается портрет, собранный по другим промптам разделов
   * (или без версии вовсе — такие жили до правила абстракции 2026-09-23).
   * Только чтение: пересборка — по нажатию человека, фоновых вызовов ИИ нет.
   */
  async isPortraitStale(): Promise<boolean> {
    const current = portraitPromptsVersion();
    // NB-12: «не прочиталось» ≠ «свежий»: отказ пробрасывается в LoadState.
    const db = await getLocalDb();
    const cached = await db.get('aiPortrait', 'singleton');
    if (cached?.portrait) return cached.promptVersion !== current;
    // Портрет доехал только в localStorage (после очистки устройства облако
    // отдаёт текст без версии) — предложение обновления честно показываем.
    const local = localStorage.getItem(portraitCacheKey(getCurrentUser()?.uid));
    return !!local;
  },

  // partial — хоть один раздел взят из кэша по прежним данным или остался заглушкой
  // «в процессе анализа»: это не «портрет обновлён» без оговорок.
  async generate(opts?: CallAiOptions): Promise<{ ok: true; markdown: string; partial: boolean; saved: boolean } | { ok: false; error: string }> {
    const startEpoch = getPortraitEpoch();
    try {
      const db = await getLocalDb();
      // AP-3 + DY6-2 (самопроверка 26.10): список граней берём там же, где его
      // берут все читатели. Здесь лежала СВОЯ копия правила — только по
      // `noteIds`, — и грань, чей источник диалог о скрытой заметке
      // (`dialogueIds`), портрет отправлял провайдеру, хотя `getAll` её прятал.
      const facets = await AIProfileFacetService.getAll();
      const visibleKeys = await loadVisibleNoteKeys();

      // TICKET-053: Compile communication preferences from chat memory
      // Приёмка ai-privacy: портрет — тот же фильтр памяти, что и разговор: источник
      // скрыт или неизвестен (старая непросмотренная) — в промпт не идёт.
      const rawMemories = await db.getAll('aiChatMemory');
      const docsAll = await db.getAll('documents');
      const chatMemories = await dropDeadDialogueMemories(usableMemories(rawMemories, docsAll));
      const preferences = chatMemories
        .filter(m => m.kind === 'preference')
        .map(m => `- ${m.text}`)
        .join('\n');

      // TICKET-054: Local writing style metrics
      // AP-4: скрытые и корзинные заметки не участвуют в средних.
      // TR-9: и неразобранные — их текст не участвует даже числами стиля.
      const allDocs = docsAll.filter(d => !isExcludedFromAI(d) && visibleKeys.has(d.id));
      const styleContents: string[] = [];
      for (const doc of allDocs) {
        const content = await LocalVersionService.getLatestContent(doc.id);
        if (content) styleContents.push(content);
      }
      const styleMetrics = analyzeWritingStyle(styleContents);
      const styleBlock = `\n\n[Метрики стиля письма: средняя длина слова ${styleMetrics.avgWordLength.toFixed(1)} симв, средняя длина предложения ${styleMetrics.avgSentenceLength.toFixed(1)} слов, восклицания ${styleMetrics.exclamationRate.toFixed(2)} на предложение, вопросы ${styleMetrics.questionRate.toFixed(2)} на предложение]`;

      const allSummaries = (await db.getAll('aiSummaries')).filter(s => visibleKeys.has(s.documentId));
      // Владелец 11.11: «Обновить профиль» → четыре раздела «Invalid payload». Вход
      // раздела — одно сообщение, а схема чата пускает до MAX_AI_CONTENT_LENGTH
      // (50 000) знаков; все сводки архива в несколько сотен заметок больше. Берём
      // самое весомое (грани по числу заметок, сводки — свежие первыми), пока влезает.
      const fit = (items: string[], sep: string): string => {
        const out: string[] = [];
        let len = 0;
        for (const it of items) {
          // Не влезает — пропускаем, а не обрываем: следующее может быть короче.
          if (len + it.length + sep.length > PORTRAIT_INPUT_MAX) continue;
          out.push(it);
          len += it.length + sep.length;
        }
        return out.join(sep);
      };
      let baseInput = '';
      if (facets.length >= 3) {
        baseInput = fit(facets
          .sort((a, b) => b.noteCount - a.noteCount)
          .map(f => `**${f.label}** (${f.noteCount} заметок): ${f.summary}`), '\n');
      } else {
        if (allSummaries.length < 3) {
          return { ok: false, error: 'NOT_ENOUGH_DATA' };
        }
        baseInput = fit([...allSummaries].sort((a, b) => (b.processedAt ?? 0) - (a.processedAt ?? 0)).map((s, i) => {
          const parts = [`Запись ${i + 1}:`];
          if (s.summary) parts.push(`  Суть: ${s.summary}`);
          if (s.tone) parts.push(`  Тон: ${s.tone}`);
          if (s.themes?.length) parts.push(`  Темы: ${s.themes.join(', ')}`);
          if (s.insights?.length) s.insights.forEach(ins => parts.push(`  • ${ins}`));
          return parts.join('\n');
        }), '\n\n');
      }

      // PX-2: у раздела «Стиль общения» больше нет baseInput — на всех сводках с
      // их темами и инсайтами. Модель пересказывала темы и писала раздел на
      // несколько экранов с подзаголовками, где список ключевых тем (кейс 9.9).
      // Вход раздела — то, что и про «как говорить»: метрики стиля, тона записей
      // и предпочтения из памяти; текстов сводок, тем и инсайтов в нём нет.
      const tones = [...new Set(allSummaries.map(s => s.tone?.trim()).filter((t): t is string => !!t))];
      const toneBlock = tones.length ? `\n\n[Тоны записей: ${tones.join(', ')}]` : '';

      // Load cached sections
      let cache: PortraitCacheData = {};
      try {
        localStorage.removeItem(LEGACY_SECTIONS_CACHE_KEY);
        const raw = localStorage.getItem(sectionsCacheKey(getCurrentUser()?.uid));
        if (raw) cache = JSON.parse(raw);
      } catch { /* ignore */ }

      // Backlog "de-personalised portrait" (docs/backlog-ideas-2026-09-11.md),
      // a first pass at shape 2 — not a second stored version, just a stricter
      // prompt on the one that leaves the device with every chat message.
      // `baseInput` below carries names and situations by design (the facet
      // summariser is instructed to keep them literal, for accurate retrieval
      // — see summarizeFacet.logic.ts's SYSTEM_PROMPT); this instruction is
      // what turns that into character traits before it ever reaches Markdown.

      const sections = [
        {
          key: 'themes' as const,
          title: 'Темы и интересы',
          prompt: SYSTEM_TASK_PROMPTS.profileThemes,
          input: baseInput + styleBlock,
        },
        {
          key: 'emotional_patterns' as const,
          title: 'Эмоциональные паттерны',
          prompt: SYSTEM_TASK_PROMPTS.profileEmotionalPatterns,
          input: baseInput + styleBlock,
        },
        {
          key: 'strengths' as const,
          title: 'Сильные стороны',
          prompt: SYSTEM_TASK_PROMPTS.profileStrengths,
          input: baseInput,
        },
        {
          key: 'growth' as const,
          title: 'Зоны роста',
          prompt: SYSTEM_TASK_PROMPTS.profileGrowth,
          input: baseInput,
        },
        {
          key: 'communication_prefs' as const,
          title: 'Стиль общения',
          prompt: SYSTEM_TASK_PROMPTS.profileCommunication,
          input: styleBlock + toneBlock + (preferences ? `\n\nПредпочтения: ${preferences}` : ''),
        },
      ];

      // PX-2: раздел про общение — проза в 3–5 предложений. Заголовки, пункты или
      // простыня означают, что модель описала темы, а не то, как говорить.
      const sectionShapeBad = (text: string): boolean =>
        /^#{2,6}\s/m.test(text)
        || /^\s*(?:[-—•]|\d+[.)])\s/m.test(text)
        || text.length > 900;

      // Аудит 02.12 (H-1): разделы уходят модели по одному, проход идёт минуты. Скрытие
      // или удаление заметки поднимает эпоху портрета — следующий раздел (с темами и
      // выводами той заметки) уже не отправляется, проход сдаётся до записи.
      // Аудит 12.12 (Н-3): эпоха — счётчик одной вкладки, скрытие в соседней или с
      // другого устройства её не поднимает. Источники входов перечитываются из общей
      // базы перед каждым разделом и перед записью.
      const sources = {
        noteIds: new Set([
          ...allDocs.map(d => d.id),
          ...facets.flatMap(f => f.noteIds),
          // В промпт из памяти идут только предпочтения.
          ...chatMemories.filter(m => m.kind === 'preference').flatMap(m => m.sourceDocumentIds ?? []),
        ]),
        dialogueIds: new Set(facets.flatMap(f => f.dialogueIds ?? [])),
        memoryDialogueIds: new Set(chatMemories.filter(m => m.kind === 'preference').flatMap(m => m.sourceDialogueId ? [m.sourceDialogueId] : [])),
      };
      // Ревью 0.11.54: эпоха — после чтения источников. Стирание, пришедшее, пока они
      // читались, иначе не видно: savePortrait берёт уже новую эпоху и пишет портрет.
      const stillValid = async (): Promise<boolean> =>
        await sourcesStillVisible(sources) && getPortraitEpoch() === startEpoch;
      let invalidated = false;
      const callSection = async (sec: (typeof sections)[number]): Promise<string | null> => {
        if (!(await stillValid())) { invalidated = true; return null; }
        const result = await AIService.chat({
          personaId: 'custom',
          callType: 'system_task',
          customSystemPrompt: sec.prompt,
          messages: [{
            role: 'user',
            content: `${sec.title} на основе данных:\n\n${sec.input}\n\n3-5 предложений, без заголовков и списков.`,
          }],
        }, ...(opts ? [opts] : []));
        return result.ok && result.text ? result.text : null;
      };

      const activeSections: Record<string, string> = {};
      let staleSections = false;
      let placeholderSections = false;
      const generated = new Set<string>();

      for (const sec of sections) {
        // Hash the prompt along with the input: the cache otherwise keys only
        // on `input`, so editing a prompt (like the abstraction rule above)
        // would silently keep serving sections generated under the old one
        // to every account whose facets/summaries have not changed since.
        const hash = await sha256Hex(sec.prompt + sec.input);
        const cached = cache[sec.key];

        if (cached && cached.hash === hash && cached.content) {
          activeSections[sec.key] = cached.content;
          generated.add(sec.key);
        } else {
          // Regenerate section if budget allows
          if (AIBackgroundBudget.canSpend(1)) {
            const first = await callSection(sec);

            if (first !== null) {
              AIBackgroundBudget.spend(1);
              let text = first;
              if (sec.key === 'communication_prefs' && sectionShapeBad(text)) {
                // Один повторный вызов. Не исправилось — оставляем как есть:
                // строгий ход от тем защищает PX-1, а в журнал идёт только длина.
                if (AIBackgroundBudget.canSpend(1)) {
                  const again = await callSection(sec);
                  if (again !== null) {
                    AIBackgroundBudget.spend(1);
                    text = again;
                  }
                }
                if (sectionShapeBad(text)) {
                  reportError(new Error(`communication_prefs: ${text.length} зн. после ретрая, форма не выдержана`), { action: 'ai_profile_section_shape' });
                }
              }
              activeSections[sec.key] = text;
              cache[sec.key] = { content: text, hash };
              generated.add(sec.key);
            } else {
              // Fallback to cache if request fails
              if (cached?.content) {
                activeSections[sec.key] = cached.content;
                generated.add(sec.key);
                if (cached.hash !== hash) staleSections = true;
              } else {
                activeSections[sec.key] = 'Раздел находится в процессе анализа…';
                placeholderSections = true;
              }
            }
          } else {
            // Re-use cache if out of budget
            if (cached?.content) {
              activeSections[sec.key] = cached.content;
              generated.add(sec.key);
              if (cached.hash !== hash) staleSections = true;
            } else {
              activeSections[sec.key] = 'Раздел находится в процессе анализа…';
              placeholderSections = true;
            }
          }
        }
      }

      // Пока шёл проход, удалили заметку — портрет мог опираться на неё (R3-009).
      if (invalidated || !(await stillValid())) {
        return { ok: false, error: 'invalidated_during_generation' };
      }

      // Save sections cache (so successfully generated sections are preserved for cheap retry)
      try {
        localStorage.setItem(sectionsCacheKey(getCurrentUser()?.uid), JSON.stringify(cache));
      } catch { /* ignore */ }

      // If any section failed generation and had no cached content, do NOT save a degraded portrait
      if (generated.size < sections.length) {
        return { ok: false, error: 'partial_generation_failed' };
      }

      // Reassemble final markdown
      const finalMarkdown = `# Психологический портрет пользователя

## Темы и интересы
${activeSections.themes}

## Эмоциональные паттерны
${activeSections.emotional_patterns}

## Сильные стороны
${activeSections.strengths}

## Зоны роста
${activeSections.growth}

## Стиль общения
${activeSections.communication_prefs}
`;

      const saved = await this.savePortrait(finalMarkdown, { staleSections });
      return { ok: true, markdown: finalMarkdown, saved, partial: staleSections || placeholderSections };
    } catch (e) {
      reportError(e, { action: 'ai_profile_generate' });
      return { ok: false, error: String(e) };
    }
  },

  async exportMarkdown(): Promise<string | null> {
    const portrait = localStorage.getItem(portraitCacheKey(getCurrentUser()?.uid));
    if (!portrait) return null;

    const blob = new Blob([portrait], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-profile-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    return portrait;
  },
};
