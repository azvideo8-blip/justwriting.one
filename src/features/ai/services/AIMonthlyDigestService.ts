import { getLocalDb, type AIMonthlyDigest } from '../../../core/storage/localDb';
import { AITimelineService } from './AITimelineService';
import { AIService } from './AIService';
import { AIBackgroundBudget } from './AIBackgroundBudget';
import { LocalStoreSyncService } from '../../../core/services/LocalStoreSyncService';


import type { CallAiOptions } from '../../../core/ai/callAi';
import { derivedWriteGuard } from '../../../core/ai/derivedGeneration';
import { putDerived } from '../../../core/ai/derivedWrite';
import { getCurrentUser } from '../../../core/auth';

// Дедупликация одновременной пересборки одного месяца. Единственный вызов —
// обновление профиля по нажатию человека (AIProfileRefreshService), но оно идёт
// по месяцам подряд; без стража повторный вход в тот же месяц платил бы за
// вторую summarizeFacet, пока первая ещё не записала дайджест.
const inFlightMonths = new Set<string>();

export const AIMonthlyDigestService = {
  // false — сводка месяца не собрана (бюджет, отказ поставщика); true — собрана
  // или пересобирать не нужно. Фоновые вызовы итог не читают, «Обновить профиль» — читает.
  async generateForMonth(month: string, opts?: CallAiOptions): Promise<boolean> {
    if (inFlightMonths.has(month)) return true;
    inFlightMonths.add(month);
    try {
      return await generateForMonthInner(month, opts);
    } finally {
      inFlightMonths.delete(month);
    }
  },

  async get(month: string): Promise<AIMonthlyDigest | undefined> {
    const db = await getLocalDb();
    const digest = await db.get('aiMonthlyDigest', month);
    return digest && (await coversOnlyLiveNotes(digest)) ? digest : undefined;
  },

  async getRecent(n = 3): Promise<AIMonthlyDigest[]> {
    const db = await getLocalDb();
    const all = (await db.getAll('aiMonthlyDigest')).sort((a, b) => b.month.localeCompare(a.month));
    const out: AIMonthlyDigest[] = [];
    for (const d of all) {
      if (out.length >= n) break;
      if (await coversOnlyLiveNotes(d)) out.push(d);
    }
    return out;
  },

  /** AP-1: месяц, в котором лежала скрытая или удалённая заметка, больше не хранится. */
  async deleteMonth(month: string): Promise<void> {
    const db = await getLocalDb();
    await db.delete('aiMonthlyDigest', month);
    LocalStoreSyncService.scheduleStoreDelete('aiMonthlyDigest', month, 'any');
  },
};

async function generateForMonthInner(month: string, opts?: CallAiOptions): Promise<boolean> {
    const db = await getLocalDb();
    const existing = await db.get('aiMonthlyDigest', month);
    // Дейлик 01.12 Н-1: номер заметки из обзора, которой на устройстве нет вовсе (сняли
    // локальную копию; обзор собран на другом устройстве со своими номерами), — «не
    // знаем», а не «заметки нет». Удалить или пересобрать без неё — стереть или обеднить
    // обзор и в облаке. Скрытая здесь заметка строку имеет, удалённую убрала уборка
    // purgeNoteDerivatives. Сбой чтения — тоже «не знаем»: не трогаем.
    if (existing?.noteIds?.length && await referencesUnknownNotes(existing.noteIds)) return true;

    const entries = await AITimelineService.getByMonth(month);
    // Дайджест собран из хронологии, а она скрытые и корзинные заметки уже не
    // отдаёт. Если живых записей осталось меньше двух, пересобирать не из чего:
    // удаляем дайджест, иначе он продолжает пересказывать скрытое.
    if (entries.length < 2) {
      if (existing) await AIMonthlyDigestService.deleteMonth(month);
      return true;
    }

    // 24-часовой страж бережёт от второй платной пересборки, но не от
    // устаревшего текста: noteCount больше числа живых записей значит, что
    // заметки скрыли или удалили, — тогда пересобираем, не дожидаясь суток.
    const staleCount = existing ? !(await coversOnlyLiveNotes(existing)) : false;
    if (existing && !staleCount && Date.now() - existing.generatedAt < 24 * 60 * 60 * 1000) {
      return true;
    }

    // Call summarizeFacet
    const notesInput = entries.map(e => ({
      title: e.date,
      excerpt: [e.summary ?? '', ...(e.facts ?? [])].filter(Boolean).join('. '),
    }));

    if (!AIBackgroundBudget.canSpend(1)) {
      console.warn(`[AIMonthlyDigestService] Skipping monthly digest for ${month}: background budget exhausted`);
      return false;
    }

    // Аудит 13.12 (Н-5): заметку месяца скрыли или убрали, пока ждём модель, — уборка
    // уже удалила дайджест; старый ответ его не возвращает и не отменяет удаление в облаке.
    const guard = derivedWriteGuard(getCurrentUser()?.uid, entries.map(e => e.documentId));
    const result = await AIService.summarizeFacet({
      notes: notesInput,
      focus: `${month} дневник`,
    }, ...(opts ? [opts] : []));

    if (!result.ok) {
      console.warn(`[AIMonthlyDigestService] Failed to summarize facet for month ${month}:`, result.error);
      return false;
    }

    AIBackgroundBudget.spend(1);

    // Compute dominant tone and tone/theme lists
    const toneCounts: Record<string, number> = {};
    const themeCounts: Record<string, number> = {};

    for (const entry of entries) {
      if (entry.tone) {
        const t = entry.tone.trim();
        toneCounts[t] = (toneCounts[t] ?? 0) + 1;
      }
      if (entry.themes) {
        for (const th of entry.themes) {
          const t = th.trim();
          themeCounts[t] = (themeCounts[t] ?? 0) + 1;
        }
      }
    }

    const tones = Object.entries(toneCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([tone]) => tone);

    const themes = Object.entries(themeCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([theme]) => theme);

    const dominantTone = tones[0] ?? '';
    let narrative = result.summary || '';

    // CTX-8: Append dominant tone to the narrative
    if (dominantTone) {
      narrative = `${narrative}\nПреобладающий тон месяца: ${dominantTone}.`;
    }

    const digest: AIMonthlyDigest = {
      month,
      narrative,
      tones,
      themes,
      noteCount: entries.length,
      noteIds: entries.map(e => e.documentId),
      generatedAt: Date.now(),
    };

    // Заметки дайджеста уже в страже (entries) — номер строки не нужен.
    if (!(await putDerived(db, 'aiMonthlyDigest', digest, guard, null))) return true;
    LocalStoreSyncService.scheduleStoreSync('aiMonthlyDigest', digest.month);
    return true;
}

/**
 * Приёмка ai-privacy (security-review, Vuln 4 + проверка коммита): дайджест
 * отдаётся читателям, только если ВСЕ заметки, по которым он собран, ещё живы в
 * хронологии месяца (она скрытые и корзинные уже не отдаёт). Сверка по номерам, а
 * не по количеству: «одну скрыли, одну добавили» количество не меняет. У старого
 * дайджеста номеров нет — не отдаётся до пересборки по действию человека. Сбой
 * чтения — не отдаётся: «нет ответа» не значит «всё живое». Вызовов ИИ нет.
 */
async function coversOnlyLiveNotes(digest: AIMonthlyDigest): Promise<boolean> {
  if (!digest.noteIds || digest.noteIds.length === 0) return false;
  try {
    const live = new Set((await AITimelineService.getByMonth(digest.month)).map(e => e.documentId));
    return digest.noteIds.every(id => live.has(id));
  } catch {
    return false;
  }
}

async function referencesUnknownNotes(noteIds: string[]): Promise<boolean> {
  try {
    const db = await getLocalDb();
    const known = new Set<string>();
    for (const d of await db.getAll('documents')) {
      known.add(d.id);
      if (d.uuid) known.add(d.uuid);
      if (d.linkedCloudId) known.add(d.linkedCloudId);
    }
    return noteIds.some(id => !known.has(id));
  } catch {
    return true;
  }
}
