import { getLocalDb } from '../../../core/storage/localDb';
import { AIService } from './AIService';
import { AIProfileFacetService } from './AIProfileFacetService';
import { putFacetFresh, writeFacetStore } from '../../../core/services/facetLock';
import { derivedRunGuard } from '../../../core/ai/derivedGeneration';
import { AIEmbeddingService } from './AIEmbeddingService';
import type { CallAiOptions } from '../../../core/ai/callAi';
import { getCurrentUser } from '../../../core/auth';
import { isDayLimitError } from '../types/aiErrors';
import { loadVisibleNoteKeys } from '../utils/retrieval/docSnapshot';
import { dialogueFacetVisible } from '../utils/dialogueFacetVisibility';
import { hiddenNoteIdsFromDocs } from '../utils/hiddenNoteIds';
import { reportError } from '../../../shared/errors/reportError';

export interface SummaryRow {
  documentId: string;
  themes?: string[];
  insights?: string[];
}

export function buildEvidence(
  noteIds: string[],
  summaries: SummaryRow[],
  opts: { maxThemes?: number; dialogueIds?: string[]; dialogueEventMap?: Map<string, { summary: string }> } = {},
): string {
  const { maxThemes = 8, dialogueIds = [], dialogueEventMap = new Map() } = opts;
  const idSet = new Set(noteIds);
  const rows = summaries.filter(s => idSet.has(s.documentId));

  const themeFreq = new Map<string, number>();
  const insights: string[] = [];
  for (const r of rows) {
    for (const t of r.themes ?? []) themeFreq.set(t, (themeFreq.get(t) ?? 0) + 1);
    for (const i of r.insights ?? []) if (i) insights.push(i);
  }

  const topThemes = [...themeFreq.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxThemes).map(([t]) => t);

  const parts: string[] = [];
  if (topThemes.length) parts.push(`Темы: ${topThemes.join(', ')}`);
  if (insights.length) parts.push(`Инсайты: ${insights.slice(0, 6).join('; ')}`);

  if (dialogueIds.length > 0) {
    const dlgSummaries: string[] = [];
    for (const dId of dialogueIds) {
      const event = dialogueEventMap.get(dId);
      if (event?.summary) {
        dlgSummaries.push(event.summary);
      }
    }
    if (dlgSummaries.length > 0) {
      parts.push(`Выводы диалогов: ${dlgSummaries.join('; ')}`);
    }
  }

  return parts.join('\n');
}

const MAX_EXCERPTS = 14;
const EXCERPT_CHARS = 2_000;

export type JudgeStatus = 'ok' | 'corrected' | 'flagged';
export interface JudgeLogEntry { label: string; status: JudgeStatus; issues: string[] }
export interface JudgeLog { at: number; entries: JudgeLogEntry[] }

export function judgeLogKey(uid: string | null | undefined): string {
  return uid ? `ai_judge_log_${uid}` : 'ai_judge_log_guest';
}

export const JUDGE_LOG_KEY = 'ai_judge_log';

export const AIFacetJudgeService = {
  /** The last review's log (persisted), for the UI panel. */
  getLog(): JudgeLog | null {
    try {
      const uid = getCurrentUser()?.uid;
      const key = judgeLogKey(uid);
      let raw = localStorage.getItem(key);
      if (!raw && uid) {
        // Аудит 03.12 обл. 6 (подозрение 3): общий журнал до LS-1 не знает, чей он, —
        // не переносим первому вошедшему, а стираем.
        try { localStorage.removeItem(JUDGE_LOG_KEY); } catch { /* ignore */ }
      } else if (raw) {
        try {
          localStorage.removeItem(JUDGE_LOG_KEY);
        } catch { /* ignore */ }
      }
      return raw ? (JSON.parse(raw) as JudgeLog) : null;
    } catch {
      return null;
    }
  },

  clearLog(): void {
    const uid = getCurrentUser()?.uid;
    const key = judgeLogKey(uid);
    try {
      localStorage.removeItem(key);
      localStorage.removeItem(JUDGE_LOG_KEY);
    } catch { /* намеренно: хранилище недоступно — и журнала в нём нет */ }
  },

  // unchecked — грани, до которых проверка не дошла (отказ сервиса, проход встал):
  // «проверено N — всё верно» по ним было бы неправдой.
  async review(opts?: CallAiOptions): Promise<{ judged: number; corrected: number; unchecked: number; log: JudgeLogEntry[] }> {
    return writeFacetStore(async (facetStore) => {
    // Аудит 0.11.60 (Н-2): страж прохода до снимка граней — исправленный пересказ ложится
    // на свежую строку и только если её заметки не убирали (и в соседней вкладке).
    const run = derivedRunGuard(getCurrentUser()?.uid);
    const facets = await AIProfileFacetService.getAll();
    if (facets.length === 0) return { judged: 0, corrected: 0, unchecked: 0, log: [] };

    const db = await getLocalDb();
    const summaries = (await db.getAll('aiSummaries')) as SummaryRow[];
    const analysedIds = new Set(summaries.map(s => s.documentId));
    const embeddings = await AIEmbeddingService.getAll();
    const dialogueEventMap = new Map((await db.getAll('aiDialogueEvents')).map(e => [e.dialogueId, e]));

    // Аудит 02.12 (H-1): заметку могут скрыть посреди прохода (он идёт минуты) —
    // видимость читается заново перед каждой отправкой, как в сборщике граней;
    // сбой чтения — проход останавливается. Улики и фрагменты — только видимых.
    let visible = await loadVisibleNoteKeys();
    // Скрытые от ИИ (скрыта, в корзине, нет на устройстве) — отдельно от «видимых»
    // (там ещё и TR-9: неразобранная не видна, но её грань не отравлена).
    let hidden = hiddenNoteIdsFromDocs(await db.getAll('documents'));
    // Аудит 12.12 (Н-1): головы разговоров — не снимок на весь проход: разговор
    // удаляют посреди него, и пересказ ушёл бы следующей пачкой. Перечитываются в
    // recheckVisible. Правило getAll (DY6-3): нет на устройстве, надгробие или
    // ведёт на скрытую заметку — не виден, и грань с ним не уходит вовсе.
    let dialogues = new Map((await db.getAll('aiDialogues')).map(d => [d.id, d]));
    const hiddenDialoguesOf = () => new Set(facets.flatMap(f => f.dialogueIds ?? []).filter(id => !dialogueFacetVisible(dialogues.get(id), hidden)));
    let hiddenDialogues = hiddenDialoguesOf();
    // Грань держит замок граней, и уборка скрытой заметки ждёт конца прохода. Текст
    // грани, у которой заметка или разговор скрыты от ИИ, не уходит вовсе — скрыли
    // ли её до прохода или посреди (ревью).
    const tainted = (f: (typeof facets)[number]) =>
      f.noteIds.some(id => hidden.has(id)) || (f.dialogueIds ?? []).some(id => hiddenDialogues.has(id));
    const evidenceOf = (f: (typeof facets)[number]) =>
      buildEvidence(f.noteIds.filter(id => visible.has(id)), summaries, { dialogueIds: (f.dialogueIds ?? []).filter(id => !hiddenDialogues.has(id)), dialogueEventMap });
    const recheckVisible = async (): Promise<boolean> => {
      try {
        visible = await loadVisibleNoteKeys();
        const fresh = await getLocalDb();
        hidden = hiddenNoteIdsFromDocs(await fresh.getAll('documents'));
        dialogues = new Map((await fresh.getAll('aiDialogues')).map(d => [d.id, d]));
        hiddenDialogues = hiddenDialoguesOf();
        return true;
      } catch (e) {
        reportError(e, { action: 'facet_judge_visibility_recheck' });
        return false;
      }
    };
    const payload = facets.map(f => ({ facetId: f.id, label: f.label, summary: f.summary }));

    // Pack facets into judge calls BY SIZE — a call with several long summaries
    // overruns the function timeout (gpt-oss reasoning scales with content), so
    // fixed count-chunking silently dropped the biggest facets. Budget bounds
    // per-call work; a lone oversized facet still gets its own call.
    const CHUNK_CHAR_BUDGET = 3500;
    const CHUNK_MAX = 3;
    const chunks: (typeof payload)[] = [];
    let cur: typeof payload = [];
    let curLen = 0;
    for (const p of payload) {
      const len = p.summary.length + evidenceOf(facets.find(f => f.id === p.facetId)!).length;
      if (cur.length > 0 && (curLen + len > CHUNK_CHAR_BUDGET || cur.length >= CHUNK_MAX)) {
        chunks.push(cur);
        cur = [];
        curLen = 0;
      }
      cur.push(p);
      curLen += len;
    }
    if (cur.length > 0) chunks.push(cur);
    // Sequential, and it stops on the first service-level failure. Firing every
    // chunk at once meant one dead endpoint produced one failure per chunk —
    // fifteen in a row in the log — each spending a request, its quota and its
    // accounting writes on a call that could not succeed. Whether the
    // service is up is a property of the service, not of the chunk.
    const results: Awaited<ReturnType<typeof AIService.judgeFacets>>[] = [];
    for (const c of chunks) {
      if (!(await recheckVisible())) break;
      const withEvidence = c
        .filter(p => !tainted(facets.find(f => f.id === p.facetId)!))
        .map(p => ({ ...p, evidence: evidenceOf(facets.find(f => f.id === p.facetId)!) }));
      if (withEvidence.length === 0) continue;
      const r = await AIService.judgeFacets({ facets: withEvidence }, ...(opts ? [opts] : []));
      results.push(r);
      if (!r.ok && (r.error === 'SERVER_ERROR' || r.error === 'RATE_LIMIT' || isDayLimitError(r.error) || r.error === 'NETWORK' || r.error === 'UPSTREAM' || r.error === 'UPSTREAM_QUOTA')) break;
    }
    const verdicts = results.flatMap(r => (r.ok ? r.verdicts : []));
    let unchecked = Math.max(0, facets.length - verdicts.length);
    if (verdicts.length === 0 && results.every(r => !r.ok)) {
      return { judged: 0, corrected: 0, unchecked, log: [] };
    }

    let corrected = 0;
    const log: JudgeLogEntry[] = [];
    for (const v of verdicts) {
      const facet = facets.find(f => f.id === v.facetId);
      const label = facet?.label ?? v.facetId;
      if (v.ok || !v.hint) { log.push({ label, status: 'ok', issues: [] }); continue; }
      if (!facet) { log.push({ label, status: 'flagged', issues: v.issues }); continue; }

      if (!(await recheckVisible())) { log.push({ label, status: 'flagged', issues: v.issues }); break; }
      if (tainted(facet)) { log.push({ label, status: 'flagged', issues: v.issues }); continue; }
      const texts: string[] = [];
      for (const e of embeddings) {
        // TR-9: фрагменты — только разобранных заметок; H-1: и не скрытых к этой минуте.
        if (!facet.noteIds.includes(e.documentId) || !analysedIds.has(e.documentId) || !visible.has(e.documentId)) continue;
        for (const t of e.chunkTexts ?? []) if (t.trim()) texts.push(t);
      }
      const excerpts = texts.slice(0, MAX_EXCERPTS).map(t => ({ title: '(фрагмент)', excerpt: t.slice(0, EXCERPT_CHARS) }));
      if (excerpts.length === 0) { log.push({ label, status: 'flagged', issues: v.issues }); continue; }

      const re = await AIService.summarizeFacet({ notes: excerpts, focus: facet.label, correction: v.hint }, ...(opts ? [opts] : []));
      if (!re.ok || !re.summary) { log.push({ label, status: 'flagged', issues: v.issues }); continue; }

      // Re-judge the single corrected facet once.
      if (!(await recheckVisible()) || tainted(facet)) { log.push({ label, status: 'flagged', issues: v.issues }); continue; }
      const recheck = await AIService.judgeFacets({
        facets: [{ facetId: facet.id, label: facet.label, summary: re.summary, evidence: evidenceOf(facet) }],
      }, ...(opts ? [opts] : []));
      const passed = recheck.ok && recheck.verdicts[0]?.ok;
      const wrote = passed === true && await putFacetFresh(facetStore.db, run, facet, fresh => ({ ...fresh, summary: re.summary, updatedAt: Date.now() }));
      if (wrote) {
        corrected++;
        log.push({ label, status: 'corrected', issues: v.issues });
      } else {
        // Аудит 0.11.61 (Н-4 Qoder): поправка прошла, но грань тронула уборка — грань не
        // проверена, а не «в порядке» (шаг обновления профиля смотрит на unchecked).
        if (passed === true) unchecked++;
        // Keep the original summary (conservative), no second round.
        log.push({ label, status: 'flagged', issues: v.issues });
      }
    }

    try {
      const uid = getCurrentUser()?.uid;
      const key = judgeLogKey(uid);
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), entries: log } satisfies JudgeLog));
      localStorage.removeItem(JUDGE_LOG_KEY);
    } catch { /* quota — non-critical */ }
    return { judged: verdicts.length, corrected, unchecked, log };
    });
  },
};
