import { getLocalDb } from '../storage/localDb';
import { localMonthKey } from '../utils/dateUtils';
import { invalidatePortrait, portraitBuiltHereKey } from '../ai/portraitEpoch';
import { bumpDerivedGeneration } from '../ai/derivedGeneration';
import { LocalStoreSyncService } from './LocalStoreSyncService';
import { writeFacetStore } from './facetLock';
import { reportError } from '../../shared/errors/reportError';
import { DataProvider } from '../data';
import { getCurrentUser } from '../auth';

/**
 * AP-3: производные профиля, которые пересказывают заметку дословно.
 *
 * Скрытие, корзина и полное удаление раньше расходились: скрытие чистило
 * хронологию, а грань с формулировкой заметки и портрет оставались и уходили
 * в промпты. Здесь одна уборка на все три пути: месячный дайджест (AP-1),
 * грани (id убирается, грань помечается dirty) и портрет с его кэшами.
 * Пересборка — только по действию человека: никаких вызовов ИИ отсюда.
 */
export interface PurgeDerivativesResult {
  digestFailed: boolean;
  facetsFailed: boolean;
  portraitFailed: boolean;
  /** Были ли у заметки производные (повтор после отказа помнит это, EX-1). */
  hadDerivatives: boolean;
  /** Повтор: `proceed` ответил «нет» (заметку вернули в ИИ) — уборка остановлена, не упала. */
  stopped?: boolean;
}

export async function purgeNoteDerivatives(
  noteId: string,
  ownerId?: string,
  /** Повтор после отказа (EX-1): разбор и хронологию первая попытка уже снесла,
   *  и «производных нет» тут — не ответ. assumeDerivatives — только если первая
   *  попытка их нашла; only — переделать лишь упавшие части (ревью 0.11.24:
   *  иначе портрет стирался бы на каждом проходе, пока падает другая часть). */
  opts?: {
    assumeDerivatives?: boolean; only?: { digest?: boolean; facets?: boolean; portrait?: boolean }; portraitSince?: number;
    /** Аудит 0.11.61 (Н-2 Qoder, DA-1): повтор перечитывает решение («заметка ещё скрыта»)
     *  перед каждой частью — пока он ждал замок граней, заметку могли вернуть и разобрать. */
    proceed?: () => Promise<boolean>;
  },
): Promise<PurgeDerivativesResult> {
  // Аудит 13.12 (Н-1/Н-5): сводка, вектор и дайджест, начатые до уборки, не пишутся
  // после неё — поднимаем до первого await.
  bumpDerivedGeneration(ownerId ?? getCurrentUser()?.uid, noteId);
  const db = await getLocalDb(ownerId);
  const result: PurgeDerivativesResult = { digestFailed: false, facetsFailed: false, portraitFailed: false, hadDerivatives: false };
  const part = (k: 'digest' | 'facets' | 'portrait') => !opts?.only || opts.only[k] === true;
  const go = async () => {
    if (result.stopped === true) return false;
    if (opts?.proceed && !(await opts.proceed())) result.stopped = true;
    return result.stopped !== true;
  };

  // Месяц дайджеста читается ДО удаления хронологии: на полном удалении это
  // единственный оставшийся след того, в каком месяце лежала заметка.
  // Приёмка ai-privacy (M-2): уборка вызывается и там, где заметка ничего ИИ не
  // давала (откат неудачной загрузки из облака в фоне, «убрать копию с
  // устройства», удаление неразобранной заметки). Портрет и дайджест удаляются,
  // только если у заметки были производные; иначе каждый проход синка стирал бы
  // портрет на всех устройствах. Не прочиталось — считаем, что были: «нет
  // ответа» не значит «не было».
  let hadDerivatives = opts?.assumeDerivatives === true;
  const months = new Set<string>();
  try {
    const entry = await db.get('aiTimeline', noteId);
    if (entry) hadDerivatives = true;
    if (entry?.month) months.add(entry.month);
    const doc = await db.get('documents', noteId);
    if (doc?.aiProcessed) hadDerivatives = true;
    if (!hadDerivatives && (await db.get('aiSummaries', noteId) || (doc?.uuid && await db.get('aiSummaries', doc.uuid)))) hadDerivatives = true;
    // Диалог о заметке (её тема) питает память и через неё портрет — тоже вход.
    if (!hadDerivatives) {
      for (const key of [noteId, doc?.uuid].filter((x): x is string => !!x)) {
        if ((await db.getAllFromIndex('aiDialogues', 'by-document', key)).length > 0) { hadDerivatives = true; break; }
      }
      // Случай #31: разговор с другого устройства несёт чужой местный номер и uuid.
      if (!hadDerivatives && doc?.uuid && (await db.getAll('aiDialogues')).some(d => d.documentUuid === doc.uuid)) hadDerivatives = true;
    }
    const at = doc?.lastSessionAt ?? doc?.firstSessionAt;
    if (at) months.add(localMonthKey(at));
  } catch (e) {
    hadDerivatives = true;
    reportError(e, { action: 'purgeNoteDerivatives_months', noteId });
  }
  // Дайджест, собранный по этой заметке (noteIds), — удаляется в любом месяце;
  // старый дайджест без номеров — в месяцах заметки, если у неё были производные.
  if (part('digest') && await go()) try {
    for (const d of await db.getAll('aiMonthlyDigest')) {
      const byIds = d.noteIds?.includes(noteId) === true;
      const legacyHere = d.noteIds === undefined && hadDerivatives && months.has(d.month);
      if (!byIds && !legacyHere) continue;
      await db.delete('aiMonthlyDigest', d.month);
      LocalStoreSyncService.scheduleStoreDelete('aiMonthlyDigest', d.month, 'any');
    }
  } catch (e) {
    result.digestFailed = true;
    reportError(e, { action: 'purgeNoteDerivatives_digest', noteId });
  }

  // Аудит 0.11.60 (Н-1 Qoder): пересказ граней держит замок граней на время вызовов модели
  // (минуты), и уборка портрета после секции граней ждала его — всё это время ход чата брал
  // старый портрет со скрытой заметкой. Первая уборка (не повтор) убирает портрет до замка;
  // повтор (portraitSince) — после граней: ему нужен итог их уборки (othersClean).
  let portraitDone = false;
  const dropPortrait = async () => {
    portraitDone = true;
    // Портрет — если у заметки были производные (разбор, хронология, грань): он мог
    // быть собран по сводкам, даже если заметка не попала ни в одну грань.
    // Ревью 0.11.30: повтор (EX-1) не трогает портрет, собранный заново после
    // неудачной уборки: он новее отметки отказа, собран без скрытой заметки, а облако
    // получило его со своей записью. Без отметки или старше — убираем, как раньше.
    const since = opts?.portraitSince;
    const stored = since !== undefined ? await db.get('aiPortrait', 'singleton').catch(() => undefined) : undefined;
    // Проверка безопасности: собранный заново портрет мог взять дайджест или грани
    // скрытой заметки, если их уборка ещё ждала повтора, — не трогаем его, только
    // когда все остальные части уже убраны (не в повторе и не упали в этом проходе).
    const othersClean = opts?.only?.digest !== true && opts?.only?.facets !== true
      && !result.digestFailed && !result.facetsFailed;
    // EC-12 (Г-3): «пересобран после скрытия» — только портрет, собранный на этом
    // устройстве (отметка «собран здесь» совпадает с записью): тогда обе отметки — по
    // одним часам. Приехавший с другого устройства убирается — его часы здесь не мера.
    let builtHere: number | null = null;
    try {
      const uidForMark = ownerId ?? getCurrentUser()?.uid;
      const raw = uidForMark ? localStorage.getItem(portraitBuiltHereKey(uidForMark)) : null;
      builtHere = raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
    } catch { builtHere = null; }
    const regenerated = since !== undefined && othersClean && builtHere !== null
      && stored?.updatedAt === builtHere && builtHere > since;
    if (part('portrait') && hadDerivatives && !regenerated && await go()) try {
      invalidatePortrait();
      await db.delete('aiPortrait', 'singleton');
      LocalStoreSyncService.scheduleStoreDelete('aiPortrait', 'singleton', 'any');
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('ai_user_portrait');
        for (const k of Object.keys(localStorage)) {
          if (k.startsWith('ai_user_portrait_') || k.startsWith('ai_portrait_sections')) {
            localStorage.removeItem(k);
          }
        }
      }
      // Ревью 0.11.30: облачная колонка users.ai_portrait оставалась, и getPortrait
      // брал её, когда своего портрета нет, — вывод по скрытой заметке возвращался в
      // ход чата (и на других устройствах). Облако — последним: его отказ не должен
      // оставлять локальную копию. Сбой — портрет в повтор (EX-1).
      const uid = ownerId ?? getCurrentUser()?.uid;
      if (uid && !uid.startsWith('guest')) await DataProvider.updateProfile(uid, { aiPortrait: null });
    } catch (e) {
      result.portraitFailed = true;
      reportError(e, { action: 'purgeNoteDerivatives_portrait', noteId });
    }
  };
  if (opts?.portraitSince === undefined && hadDerivatives) await dropPortrait();

  if (part('facets')) try {
    await writeFacetStore(async (store) => {
      if (!(await go())) return;
      // Аудит 0.11.60: чтение и запись — одной транзакцией. Снимок до неё (замок — только
      // этой вкладки) возвращал грани заметку, убранную уборкой в соседней вкладке.
      const tx = store.transaction();
      for (const f of await tx.store.getAll()) {
        if (!f.noteIds.includes(noteId)) continue;
        hadDerivatives = true;
        f.noteIds = f.noteIds.filter(nid => nid !== noteId);
        if (f.primaryNoteIds) f.primaryNoteIds = f.primaryNoteIds.filter(nid => nid !== noteId);
        if (f.secondaryNoteIds) f.secondaryNoteIds = f.secondaryNoteIds.filter(nid => nid !== noteId);
        f.noteCount = Math.max(0, (f.noteCount ?? 1) - 1);
        // Приёмка ai-privacy (security-review, Vuln 1): номер ушёл из грани, а
        // пересказ остался — и все стражи на чтении (смотрят на скрытые номера
        // в noteIds) пропускали грань со смешанным пересказом в промпт. Пересказ
        // стирается вместе с номером; новый — только по действию человека.
        f.summary = '';
        // То же для выдержек ещё не пересказанной грани: _excerptSeed уходит модели
        // при следующем пересказе (AIProfileFacetSummarizer) и может держать фрагмент
        // скрытой заметки. Без него пересказчик берёт фрагменты только по текущим
        // noteIds. Придуманное по заметкам название — тоже пересказ: обезличиваем,
        // новое даст пересказчик. Фиксированные (доменные) названия не трогаем.
        delete f._excerptSeed;
        if (!f.fixedLabel) f.label = 'Тема';
        f.pendingSummary = true;
        f.dirty = true;
        f.updatedAt = Date.now();
        if (f.noteIds.length === 0 && (!f.dialogueIds || f.dialogueIds.length === 0)) {
          await tx.store.delete(f.id);
          LocalStoreSyncService.scheduleStoreDelete('aiProfileFacets', f.id, 'any');
        } else {
          await tx.store.put(f);
          LocalStoreSyncService.scheduleStoreSync('aiProfileFacets', f.id);
        }
      }
      await tx.done;
    });
  } catch (e) {
    result.facetsFailed = true;
    // Грани не прочитались — не знаем, была ли в них заметка: считаем, что были
    // (как при сбое чтения месяцев выше), иначе портрет по ним остаётся.
    hadDerivatives = true;
    reportError(e, { action: 'purgeNoteDerivatives_facets', noteId });
  }

  if (!portraitDone) await dropPortrait();
  result.hadDerivatives = hadDerivatives;
  return result;
}
