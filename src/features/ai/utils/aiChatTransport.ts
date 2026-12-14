import { getCurrentUser, getIdToken } from '../../../core/auth';
import type { AIMessage } from '../services/AIService';
import type { NoteScope } from '../../../shared/ai/buildChatPrompt';
import type { HypoStats } from '../../../shared/ai/chatShape';
import { ATTACHED_NOTE_TITLE_MAX } from '../../../shared/ai/aiPolicy';
import { ATTACHED_QUESTION_SEP } from '../../../shared/ai/languageNudge';
import { claimsEmptySearch } from '../../../shared/ai/answerAudit';
import { ANSWER_REF_RE, RESULTS_FOUND_RE, RESULTS_HEAD_RE } from '../../../shared/ai/notesRefRule';
import { AIService } from '../services/AIService';
import { useAiLimitStore } from '../store/useAiLimitStore';
import { isExcludedFromAI, isPastedAttachmentId } from './isExcludedFromAI';
import { detectPersonMentions } from '../services/chatContext/personQuotes';
import { extractCitationIds } from '../services/chatContext/citations';
import type { HiddenNoteIds } from './hiddenNoteIds';
import type { getLocalDb } from '../../../core/storage/localDb';
import { truncateText } from '../../../shared/utils/textLimits';

export let _streamUnavailableUntil = 0;
export function _resetStreamUnavailable(): void {
  _streamUnavailableUntil = 0;
}
/** Для тестов: поток «недоступен», как после 404 — ход идёт прямым вызовом. */
export function _markStreamUnavailable(): void {
  _streamUnavailableUntil = Date.now() + 60_000;
}
export const CONTEXT_WINDOW = 14;

// Detect "search my notes" intent. Regex-based (not a fixed phrase list) so
// follow-ups like "а где про Сашу пишу?" also trigger. Avoids the imperative
// "напиши …" (write-for-me) by requiring a word boundary before пиш/писа.
//
// `\b` is ASCII-only: it never matches beside a Cyrillic letter, so every
// pattern below that used it was dead — `/\b(найди|поищи)\b/` is false for
// "найди про Сашу" AND for "a найди b". Half the intent detection has never
// fired; "просканируй всё" reached the model with no search at all, and
// "поищи в заметках" only worked because another pattern matched "заметк".
// LB/RB are the Cyrillic-safe boundaries the temporal patterns already use.
const LB = '(?:^|[^а-яёА-ЯЁa-zA-Z0-9])';
const RB = '(?![а-яёА-ЯЁa-zA-Z0-9])';
// A search verb alone is too broad to act on — "покажи мне картинку" is not a
// search. It has to point at something to look for.
const SEARCH_TARGET = '(про|о\\s|об\\s|что|где|когда|как|вс[ёея]|весь|всю|всех|мо[ий])';

export const NOTE_SEARCH_PATTERNS: RegExp[] = [
  new RegExp(`заметк|${LB}запис|дневник`, 'i'),
  /что годится в пост/i,
  new RegExp(
    `${LB}(найди|найти|поищи|поиск|ищу|напомни|вспомни|посмотри|посмотреть|проверь|перепроверь|глянь|собери|подбери|покажи|просканируй|сканируй|пробеги|пересмотри|поройся|прошерсти)`
    + `.{0,20}${SEARCH_TARGET}`,
    'i',
  ),
  // question word + writing/telling verb: "где про Сашу пишу", "о чём я писал"
  new RegExp(`(что|где|когда|о\\s*ч[её]м|про\\s+ко|про\\s+что|сколько|как часто).{0,40}${LB}(пиш|писа|говорил|упомина|вспомина|расска|отмеча)`, 'i'),
  // "… про X пишу/писал"
  new RegExp(`${LB}(пиш[уеёя]|писа[лнв])${RB}.{0,30}${LB}про${RB}`, 'i'),
  new RegExp(`что (я )?(обычно |часто |вообще )?(про|о)${RB}`, 'i'),
  /что у меня про|что есть про/i,
  /(?:^|[^а-яёА-ЯЁa-zA-Z0-9])(в|за|про)\s+(январ|феврал|март|апрел|ма[йе]|июн|июл|август|сентябр|октябр|ноябр|декабр)/i,
  /(?:^|[^а-яёА-ЯЁa-zA-Z0-9])(прошл|этой?|следующ)\s+(недел|месяц|год)/i,
  /(?:^|[^а-яёА-ЯЁa-zA-Z0-9])что\s+было(?![а-яёА-ЯЁa-zA-Z0-9])|(?:^|[^а-яёА-ЯЁa-zA-Z0-9])напомни(?![а-яёА-ЯЁa-zA-Z0-9])|(?:^|[^а-яёА-ЯЁa-zA-Z0-9])расскажи\s+что/i,
];

export function looksLikeNoteSearch(text: string): boolean {
  return NOTE_SEARCH_PATTERNS.some(re => re.test(text));
}

// "разбери/прочитай/посмотри" + "заметк/запис" — an analysis request. On its own
// this does NOT mean the attached note: "посмотри в моих заметках про Сашу" is a
// search. What separates them is the target, not the verb.
const ANALYSIS_INTENT = [/(заметк|запис|аскез)/i, /(разбер|разбор|проанализ|анализ|прочит|посмотр|глян)/i];
// S-1 (ревью 2): та же рамка, что в `turnScope`: архив — это множественное число
// («в старых записях», «по прошлым заметкам») или архивные слова. Единичная
// «запись»/«заметка» с определителем («по моей записи», «в сегодняшней заметке») —
// это приложенная заметка, и в поиск она не ведёт. Ветка «все/всех + заметк»
// осталась прежней: там множественное названо прямо.
const ARCHIVE_SCOPE = new RegExp(
  `${LB}(?:в|во|по)\\s+(?!(?:эт[а-яё]*|т[аое](?![а-яё])|той|тех|тем|тот|того|тому|том)\\s)(?:\\S+\\s+)?(?:заметках|заметкам|заметками|записях|записям|записями|дневник[а-яё]*|архив[а-яё]*|баз[а-яё]*)`
  + `|${LB}(везде|целиком|полностью)${RB}`
  + `|${LB}вс[еюяё]х?${RB}\\s*(мо[а-яё]+\\s*)?(заметк|запис|дневник|баз|архив)`,
  'i',
);

export function looksLikeNoteAnalysis(text: string): boolean {
  return ANALYSIS_INTENT.every(re => re.test(text));
}

/**
 * Whether to run the full-archive search for this turn.
 *
 * An attached note used to switch the search off unconditionally, so once
 * anything was attached — by hand or by the auto-attacher — no later message
 * could reach the archive, and the model answered "I only have the two notes in
 * front of me". Now the search is suppressed only for an analysis request aimed
 * at the attached note itself ("разбери эту заметку"); an analysis request that
 * names the archive ("посмотри в моих заметках про X") searches.
 */
/**
 * Единичная запись с определителем («по моей записи», «в сегодняшней заметке»,
 * «в последней записи») — это приложенная заметка, а не архив (S-1, ревью 2).
 * Множественные формы («в моих заметках», «по прошлым заметкам») отсекаются
 * смотром окончания: после основ «заметк|запис» не должно стоять -ах/-ам/-ами,
 * -ях/-ям/-ями.
 */
const POINTS_AT_ONE_NOTE = new RegExp(
  `${LB}(?:в|во|по|из|у)\\s+(?:мо[а-яё]*|наш[а-яё]*|тв[оа-яё]*|эт[а-яё]*|сегодняшн[а-яё]*|вчерашн[а-яё]*|последн[а-яё]*|прежни[а-яё]*)`
  + `\\s+(?:заметк|запис)(?!(?:ах|ам|ами|ях|ям|ями))[а-яё]*(?![а-яё])`,
  'i',
);

export function shouldRunFullSearch(text: string, hasAttachment: boolean): boolean {
  if (!looksLikeNoteSearch(text)) return false;
  if (!hasAttachment) return true;
  return (!looksLikeNoteAnalysis(text) && !POINTS_AT_ONE_NOTE.test(text)) || ARCHIVE_SCOPE.test(text);
}

// DLG-Q7 (Fable T-11): форма просьбы «похожее / другие записи». Просьба
// посмотреть другие записи на ТЕму приложенной заметки — искать надо по самой
// заметке, а не по тексту реплики («другие заметки ещё посмотри» как поисковый
// запрос не ищет ничего).
// «Похожее» перечислено формами, а не маской `похож`: «похоже, я опять
// задержалась» — оговорка, а не просьба искать, и по ней архив трогать нельзя.
// DR-1: форма `друг(?:ие|их|им)` не видела творительного падежа — после «другим»
// стоит «и», а не пробел, и ход «свяжи с другими заметками» оставался без поиска.
const SIMILAR_NOTES_FORM = /похож(?:ее|ей|ие|ых|им|ая|ую|его|ему|ем|ею)|из других|на эту тему|ещ[её]\s+(?:\S+\s+){0,2}?(?:заметк|заметок|запис)|друг(?:ие|их|им|ими)(?:\s+\S+){0,2}\s+(?:заметк|заметок|запис)|(?:заметк|заметок|запис)(?:\s+\S+){0,2}\s+друг(?:ие|их|им|ими)/i;

// Слова самой просьбы — они тему не задают. Оканчания — `[а-яё]*`, а не `\w*`:
// `\w` в JS это только ASCII, и `заметк\w*` не совпал бы ни с «заметки», ни с
// «заметку». Жадные префиксы оставлены там, где они безвредны; «самолёт»,
// «темп», «нарушение» вынесены в точные формы.
const DEMONSTRATIVE = 'эт(?:от|а|о|и|у|ой|ом|их|им)|тот|та|те|то|тех|тем|того|тому|том|сам|сама|само|сами|самого|самой|самому|самом|самых|самую|свой|своя|своё|свое|свои|своим|своих|свою';
const REQUEST_VOCABULARY = new RegExp(
  `^(?:похож[а-яё]*|заметк[а-яё]*|заметок|запис[а-яё]*|тем|тема|темы|теме|тему|темой|темах|ещ[её]|еще|тоже|пожалуйста|раз|`
  + `посмотр[а-яё]*|поищ[а-яё]*|поиск[а-яё]*|ищ[а-яё]*|найд[а-яё]*|глян[а-яё]*|провер[а-яё]*|вспомн[а-яё]*|`
  + `подбер[а-яё]*|собер[а-яё]*|покаж[а-яё]*|добав[а-яё]*|личн[а-яё]*|немног[а-яё]*|немнож[а-яё]*|кажд[а-яё]*|`
  + `друг(?:ие|их|им)|${DEMONSTRATIVE}|мой|моё|мое|моя|мои|моим|моих|мою|наш|наша|наше|наши|наших|нашим|нашу|`
  + `ваш|ваша|ваше|ваши|ваших|вашим|вашу|их|его|её|ты|вы|тебя|тебе|тобой|вам|вас|себя|себе|собой|`
  + `из|на|в|о|об|с|у|и|к|по|про|для|от|до|за|над|под|при|без|или|а|но|же|ли|как|что|много)$`,
  'i',
);

export function asksForOtherNotes(text: string): boolean {
  return SIMILAR_NOTES_FORM.test(text);
}

// R-3 (ревью 07.10): раньше своя тема определялась как любой остаток после слов
// просьбы, и любое постороннее слово выключало поиск по заметке: «добавь немного
// личного из других моих заметок, сейчас суховато» — «сейчас» и «суховато» тему
// не задают. Предмет поиска должен быть назван явно: предлогом темы с
// содержательным словом либо именем/ролью человека.
const TOPIC_PREP_RE = /(?:^|[^а-яё])(?:про|насчёт|на\s+тему|по\s+поводу|обо|об|о)(?![а-яё])/i;

function namesSearchTopic(text: string): boolean {
  const at = TOPIC_PREP_RE.exec(text);
  if (at) {
    const after = text.slice(at.index + at[0].length).replace(/[^\p{L}\p{N}]+/gu, ' ');
    if (after.split(' ').some(w => w.length > 1 && !REQUEST_VOCABULARY.test(w))) return true;
  }
  return detectPersonMentions(text, {}).length > 0;
}

export function asksForSimilarNotes(text: string): boolean {
  if (!SIMILAR_NOTES_FORM.test(text)) return false;
  return !namesSearchTopic(text);
}

/**
 * Случай #20 (20.1, владелец 29.10): заметка сама ссылается на прошлые записи —
 * «в одной из ранних заметок про X», «в прошлых записях о X», «раньше писал про X».
 * Такая ссылка и есть предмет поиска похожего: ищем по X, а не по разбору всей
 * заметки. Возвращает темы по порядку, без повторов; X — до 6 слов.
 */
const EARLIER_NOTES_REF = /(?:(?:в|из)\s+(?:одной\s+из\s+|одну\s+из\s+|нескольких\s+|паре\s+)?(?:своих\s+|моих\s+)?(?:ранних|прошлых|предыдущих|старых|давних|прежних)\s+(?:заметок|заметках|записей|записях)|(?:раньше|ранее|уже)\s+писал[аи]?|писал[аи]?\s+(?:раньше|ранее|уже))\s+(?:(?:было|была|шла\s+речь|говорилось|писалось)\s+)?(?:про|об|обо|о)\s+(?:(?:то|том),?\s+(?:что|как)\s+)?([^.,;:!?\n«»"()]{3,80})/giu;

const TOPIC_STOP = /^(и|а|но|где|когда|что|как|там|тогда|я|ты|мы|он|она|они|уже|это|этого|этом|том|нём|нем|ней|него|неё|нее|них|себе|себя|меня|мне|тебя|тебе|нас|вас|то|тот|той|та|те|всё|все|был|была|было|были|писал[аи]?|разбирал[аи]?|сегодня|вчера|выше|ниже|здесь|тут)$/iu;

export function referencedEarlierTopics(content: string): string[] {
  const topics: string[] = [];
  for (const m of content.matchAll(EARLIER_NOTES_REF)) {
    // Тема — до первого служебного слова: «про отца я уже это разбирал» → «отца».
    const words: string[] = [];
    for (const w of (m[1] ?? '').trim().split(/\s+/)) {
      if (TOPIC_STOP.test(w) || words.length === 6) break;
      words.push(w);
    }
    const topic = words.join(' ');
    if (topic.length >= 3 && !topics.some(t => t.toLowerCase() === topic.toLowerCase())) topics.push(topic);
  }
  return topics;
}

/**
 * К23-1 (случай #23): реплика человека отсылает к своей записи — «как я писал про X»,
 * «я писал о X», «в записи про X». Без «раньше / уже», в отличие от формы в тексте
 * заметки. Тема — до шести слов, местоимение («про это», «об этом») — не тема;
 * «в этой заметке» — про приложенную, а не про другую запись.
 */
const OWN_NOTE_REF = /(?:(?:^|[^а-яё])я\s+(?:уже\s+|раньше\s+|ранее\s+)?(?:писал[аи]?|записывал[аи]?|записал[аи]?)|(?:^|[^а-яё])в\s+(?:другой\s+|одной\s+|старой\s+|прошлой\s+)?(?:записи|заметке))\s+(?:(?:было|шла\s+речь|говорилось)\s+)?(?:про|об|обо|о)\s+([^.,;:!?\n«»"()]{3,80})/giu;

// Ревью 0.11.13: «В этой заметке я писал про X», «здесь я писал о X» — про
// приложенную; проверка по всей реплике, а не по совпадению (оно начинается с «я»).
const THIS_NOTE_REF = /(?:в\s+(?:этой|данной)\s+(?:записи|заметке)|(?:^|[^а-яё])(?:здесь|тут)\s+я\s)/iu;

export function referencedOwnTopics(text: string): string[] {
  if (THIS_NOTE_REF.test(text)) return [];
  const topics = referencedEarlierTopics(text);
  for (const m of text.matchAll(OWN_NOTE_REF)) {
    const words: string[] = [];
    for (const w of (m[1] ?? '').trim().split(/\s+/)) {
      if (TOPIC_STOP.test(w) || words.length === 6) break;
      words.push(w);
    }
    const topic = words.join(' ');
    if (topic.length >= 3 && !topics.some(t => t.toLowerCase() === topic.toLowerCase())) topics.push(topic);
  }
  return topics;
}

// A chat message sent to the API is capped at 10K chars. An attached note is
// always collapsed to its marker + question — its text travels via
// documentContent — and a hard slice is the final safety net.
export const API_MSG_CAP = 9_500;
export const API_ASSISTANT_OLD_CAP = 1_500;

export function cleanAttachedTitle(title: string): string {
  // S-44.5: сервер узнаёт маркер только до ATTACHED_NOTE_TITLE_MAX символов
  // названия (aiPolicy); импорт пропускает 500 — длиннее режем здесь.
  return (title || '').replace(/"/g, "'").replace(/[\r\n]+/g, ' ').slice(0, ATTACHED_NOTE_TITLE_MAX);
}

// S-39: ходы, записанные до S-3, несут в названии кавычки и переводы строк —
// шапку узнаём по началу маркера, сам маркер читаем до первого `"]` в конце
// строки, название на выходе нормализуем (иначе тело такого хода уходило в API).
// S-51: ходы до 2026-07-15 (v0.7.30–0.7.50 и старше) шапки `[#id · дата]` не
// имеют — только маркер, тело и, возможно, «Вопрос: …». Без этой формы их тело
// уходило в историю, в перегенерацию и в извлечение памяти целиком.
const ATTACHED_HEAD = /^(?:\[#[^\]\n]*\]\n)?\[Прикреплена заметка: "/;
const ATTACHED_MARKER = /^\[Прикреплена заметка: "([\s\S]*?)"\]$/gm;
const QUESTION_SEP = ATTACHED_QUESTION_SEP;
const LEGACY_BODY_MIN = 1500;

export interface AttachedParseOptions {
  /**
   * S-63: заметка-тема диалога скрыта от ИИ, в корзине или удалена — хвост
   * старого хода без шапки и без разделителя режется при любой длине, а не
   * только длиннее LEGACY_BODY_MIN (короткое тело скрытой заметки иначе уходило
   * в историю, память и закрывающую сводку).
   */
  legacyNoteHidden?: boolean | undefined;
  /**
   * AP-2: id заметок, скрытых от ИИ или удалённых. Ответ ассистента, который на
   * них ссылается, в модель не идёт: цитата в старом ответе переживает скрытие
   * заметки, и фильтр приложенной заметки её не видит.
   */
  hiddenCitationIds?: HiddenNoteIds | undefined;
  /** M-2: заметка-тема диалога скрыта — ответы ассистента уходят заглушкой. */
  topicHidden?: boolean | undefined;
}

/**
 * Н-1 (дейлик 2026-10-23): название скрытой заметки в маркере хода. Маркер
 * остаётся (порядок маркеров держит DG-1-разметку), название — нет.
 */
export const HIDDEN_NOTE_TITLE = 'заметка скрыта от ИИ';

/** AP-2: чем заменяется в истории ответ, цитировавший скрытую заметку. */
export const HIDDEN_ANSWER_PLACEHOLDER = '[ответ о скрытой заметке]';

/** AP-2: ссылается ли текст на одну из скрытых заметок. */
export function citesAnyId(content: string, hiddenIds: HiddenNoteIds): boolean {
  if (hiddenIds.size === 0) return false;
  return extractCitationIds(content).some(id => hiddenIds.has(id));
}

type LegacyLookupDb = Pick<Awaited<ReturnType<typeof getLocalDb>>, 'get' | 'getAll'>;

/**
 * S-63: скрыта ли заметка-тема диалога. По `dialogue.documentId`; у диалогов
 * без связи — по названию из маркеров ходов без шапки (нет такой заметки —
 * тоже «скрыта»). Ходов без шапки нет — проверять нечего.
 */
export async function legacyNoteHidden(
  dialogue: { documentId?: string | undefined; documentUuid?: string | undefined; messages: { role: string; content: string }[] },
  db: LegacyLookupDb,
): Promise<boolean> {
  const legacyTitles = new Set<string>();
  for (const m of dialogue.messages) {
    if (m.role !== 'user' || m.content.startsWith('[#') || !ATTACHED_HEAD.test(m.content)) continue;
    for (const f of m.content.matchAll(ATTACHED_MARKER)) legacyTitles.add(cleanAttachedTitle(f[1]!));
  }
  if (legacyTitles.size === 0) return false;
  try {
    if (dialogue.documentId) {
      const own = await db.get('documents', dialogue.documentId);
      const byUuid = !own && dialogue.documentUuid ? (await db.getAll('documents')).find(d => d.uuid === dialogue.documentUuid) : undefined;
      return isExcludedFromAI(own ?? byUuid);
    }
    const sameTitle = (await db.getAll('documents')).filter(d => legacyTitles.has(cleanAttachedTitle(d.title ?? '')));
    return sameTitle.length === 0 || sameTitle.every(d => isExcludedFromAI(d));
  } catch {
    return true;
  }
}

const HEAD_LINE = /^\[#([^\s\]]+) · (\d{4}-\d{2}-\d{2})\]$/;

/** Шапка `[#id · дата]` строкой прямо над маркером, который начинается с `index`. */
function headAbove(head: string, index: number): { id: string; date: string } | null {
  const before = head.slice(0, index);
  if (!before.endsWith('\n')) return null;
  const h = HEAD_LINE.exec(before.slice(before.lastIndexOf('\n', before.length - 2) + 1, -1));
  return h ? { id: h[1]!, date: h[2]! } : null;
}

/**
 * Показанный ход с приложенной заметкой (`[#id · дата]` + маркер + тело +
 * «Вопрос: …», см. useAIPageData) → маркеры и вопрос. null — обычное сообщение,
 * в том числе набранный вручную текст, похожий на шапку, но без закрытого
 * маркера (S-51: раньше такой ход уходил пустой строкой).
 */
export function splitAttachedMessage(content: string, opts?: AttachedParseOptions): { markers: string; question: string } | null {
  if (!ATTACHED_HEAD.test(content)) return null;
  const q = content.lastIndexOf(QUESTION_SEP);
  const head = q === -1 ? content : content.slice(0, q);
  const found = [...head.matchAll(ATTACHED_MARKER)];
  if (found.length === 0) return null;
  // Н-1: у маркера с шапкой скрытость — по id (вставленный текст не заметка),
  // у маркера без шапки id нет — по заметке-теме (legacyNoteHidden).
  const markers = found.map(m => {
    const h = headAbove(head, m.index!);
    const hidden = h
      ? !isPastedAttachmentId(h.id) && !!opts?.hiddenCitationIds?.has(h.id)
      : !!opts?.legacyNoteHidden;
    return `[Прикреплена заметка: "${hidden ? HIDDEN_NOTE_TITLE : cleanAttachedTitle(m[1]!)}"]`;
  });
  // Без шапки и без «Вопрос:» одна форма на два смысла: старый ход «маркер +
  // тело заметки» (0.7.30–0.7.50) и ход с длинной заметкой «маркер + вопрос»
  // (с 0.7.22 по сей день, тело едет отдельно). ponytail: различаем по длине
  // хвоста — вопрос короче LEGACY_BODY_MIN, тело заметки длиннее; хвост короче
  // остаётся как есть (утечка тела ограничена этим порогом). S-63: с этого
  // клиента вопрос всегда за разделителем, двусмысленны только старые записи;
  // скрытая заметка-тема (legacyNoteHidden) режет хвост при любой длине.
  if (!content.startsWith('[#') && q === -1 && found.length === 1 && !opts?.legacyNoteHidden) {
    const last = found[0]!;
    const tail = head.slice(last.index! + last[0].length).trim();
    if (tail.length <= LEGACY_BODY_MIN) return null;
  }
  return {
    markers: markers.join('\n'),
    question: q === -1 ? '' : content.slice(q + QUESTION_SEP.length).trim(),
  };
}

export function toApiContent(content: string, cap = API_MSG_CAP, opts?: AttachedParseOptions): string {
  // Тело заметки в историю не идёт: модель читает её из documentContent (где
  // её не пропускают, если она скрыта от ИИ), а дневниковое «забудь всё» в
  // сообщении ловил фильтр инъекций и отбивал весь диалог (R3-004, R3-007).
  const attached = splitAttachedMessage(content, opts);
  if (attached) return attached.question ? `${attached.markers}\n\n${attached.question}` : attached.markers;
  if (content.length <= cap) return content;
  const noteMatch = content.match(/^\[Прикреплена заметка: "[^"]+"\]/);
  if (noteMatch) return noteMatch[0];
  return truncateText(content, cap, { maxCodeUnits: cap });
}

export function pruneMessages(messages: AIMessage[]): AIMessage[] {
  const chatOnly = messages.filter(m => m.type !== 'system');
  if (chatOnly.length <= CONTEXT_WINDOW) return chatOnly;
  const first = chatOnly[0];
  if (!first) return chatOnly;
  const rest = chatOnly.slice(-CONTEXT_WINDOW);
  if (first === rest[0]) return rest;
  return [first, ...rest];
}

/**
 * PROMPT-2: Cap assistant messages older than the last two to ~1500 chars (head).
 * User messages remain intact (up to API_MSG_CAP).
 */
// DG-1 (живые диалоги 8.2, 8.3, 12.1): ход с прошлой приложенной заметкой
// уходит в историю маркером без текста и без даты — модель брала свои прошлые
// ответы о ней за её текст и путала дни. Маркер такой заметки получает дату из
// шапки и пометку, что текста нет; заметка текущей темы (последняя приложенная)
// и скрытые — без пометки.
// DE-3: размечается КАЖДЫЙ маркер хода своей шапкой (раньше — только первый),
// текущие — все заметки последнего хода с вложением. Маркер без шапки (ходы до
// 2026-07-15 и «не влезшие» до 0.10.8) получает пометку без даты.
const API_MARKER = /^(\[Прикреплена заметка: "[\s\S]*?")\]$/gm;

/** Шапка `[#id · дата]` строкой над каждым маркером хода; null — маркер без шапки. */
function markerHeads(content: string, opts?: AttachedParseOptions): Array<{ id: string; date: string } | null> | null {
  if (!splitAttachedMessage(content, opts)) return null;
  const q = content.lastIndexOf(QUESTION_SEP);
  const head = q === -1 ? content : content.slice(0, q);
  return [...head.matchAll(ATTACHED_MARKER)].map(m => headAbove(head, m.index!));
}

/**
 * К24-3 (случай #24): в ходе с выдачей модель повторяла свой прошлый ответ
 * «ничего не нашлось» из истории — хотя под ответом стоял список найденного.
 * Прошлый ответ, который целиком был отказом (признак — тот же, что у сигнала
 * `empty_claim_with_results`, и без единой ссылки), в таком ходе заменяется
 * служебной пометкой. В ходе без выдачи история цела: там отказ — правда.
 */
export const STALE_EMPTY_CLAIM_NOTE = '[Служебно: в том ходе поиск по записям ничего не дал.]';

export function withoutStaleEmptyClaims(messages: AIMessage[], documentContent: string | null | undefined): AIMessage[] {
  const doc = documentContent ?? '';
  if (!RESULTS_HEAD_RE.test(doc) || !RESULTS_FOUND_RE.test(doc)) return messages;
  return messages.map(m => (m.role === 'assistant' && claimsEmptySearch(m.content) && [...m.content.matchAll(ANSWER_REF_RE)].length === 0
    ? { ...m, content: STALE_EMPTY_CLAIM_NOTE }
    : m));
}

export function prepareApiMessages(messages: AIMessage[], opts?: AttachedParseOptions): AIMessage[] {
  const pruned = pruneMessages(messages.filter(m => m.type !== 'system'));
  const heads = pruned.map(m => (m.role === 'user' ? markerHeads(m.content, opts) : null));
  let currentIdx = -1;
  heads.forEach((h, i) => { if (h) currentIdx = i; });
  const currentIds = new Set((heads[currentIdx] ?? []).flatMap(h => (h ? [h.id] : [])));
  const assistantIndices: number[] = [];
  for (let i = 0; i < pruned.length; i++) {
    if (pruned[i]?.role === 'assistant') {
      assistantIndices.push(i);
    }
  }
  const lastTwoAssistant = new Set(assistantIndices.slice(-2));
  const hiddenIds: HiddenNoteIds = opts?.hiddenCitationIds ?? new Set<string>();

  return pruned.map((m, idx) => {
    // AP-2: ответ с цитатой скрытой/удалённой заметки не уходит модели даже
    // обрезанным: сам текст ответа и есть пересказ скрытого.
    if (m.role === 'assistant' && (opts?.topicHidden || citesAnyId(m.content, hiddenIds))) {
      return { ...m, content: HIDDEN_ANSWER_PLACEHOLDER };
    }
    if (m.role === 'assistant' && !lastTwoAssistant.has(idx)) {
      return { ...m, content: toApiContent(m.content, API_ASSISTANT_OLD_CAP, opts) };
    }
    const content = toApiContent(m.content, API_MSG_CAP, opts);
    const turnHeads = heads[idx];
    if (turnHeads && idx !== currentIdx) {
      let i = 0;
      return {
        ...m,
        content: content.replace(API_MARKER, (marker, open: string) => {
          const h = turnHeads[i++];
          // undefined — строка вопроса, похожая на маркер: маркеры хода идут первыми.
          if (h === undefined || (h && (currentIds.has(h.id) || hiddenIds.has(h.id)))) return marker;
          return `${open}${h ? ` · ${h.date}` : ''} · текста этой заметки в этом ходе нет]`;
        }),
      };
    }
    return { ...m, content };
  });
}

// AUDIT-part3 2: единая точка разбора кода ошибки из тела ответа. Сервер в
// переходный период шлёт обе формы ({error:'CODE'} и {error:{code,message}}) —
// PWA держит старый бандл у части клиентов, поэтому сервер не может выбрать
// одну форму сразу, а клиент обязан понимать обе.
export function extractErrorCode(body: unknown): string | undefined {
  const e = (body as { error?: unknown } | null | undefined)?.error;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && 'code' in e) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string') return c;
  }
  return undefined;
}

export async function streamChat(params: {
  personaId: string;
  customSystemPrompt?: string | undefined;
  messages: AIMessage[];
  documentContent?: string | undefined;
  documentMood?: string | undefined;
  userPortrait?: string | null | undefined;
  memoryContext?: string | null | undefined;
  noteScope?: NoteScope | undefined;
  /** PR-10: род автора, посчитанный по текстам хода (только Редактор). */
  authorGender?: 'm' | 'f' | undefined;
  responseLength?: 'short' | 'standard' | 'detailed' | undefined;
  reasoning?: boolean | undefined;
  /** DLG-Q3: кризисный ход — сигнал уезжает отдельным полем, не текстом в контексте. */
  crisis?: boolean | undefined;
  /** Разбор 18.11: счётчики подбора опор — только в журнал сервера. */
  hypoStats?: HypoStats | undefined;
  signal?: AbortSignal | undefined;
  onChunk: (partial: string, reasoning: string | null) => void;
}): Promise<string> {
  const user = getCurrentUser();
  if (!user) {
    throw new Error('You must be logged in to chat with the AI.');
  }

  const { getAiConsent, isProfileLoaded } = await import('../../../core/ai/aiConsent');
  if (isProfileLoaded(user.uid) && !getAiConsent(user.uid)) {
    throw Object.assign(new Error('AI_CONSENT_REQUIRED'), { code: 'AI_CONSENT_REQUIRED' });
  }

  const idToken = await getIdToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };

  const response = await fetch('/api/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      personaId: params.personaId,
      customSystemPrompt: params.customSystemPrompt,
      messages: params.messages.map(({ role, content }) => ({ role, content })),
      documentContent: params.documentContent,
      documentMood: params.documentMood,
      userPortrait: params.userPortrait,
      memoryContext: params.memoryContext,
      noteScope: params.noteScope,
      authorGender: params.authorGender,
      responseLength: params.responseLength,
      reasoning: params.reasoning,
      crisis: params.crisis,
      ...(params.hypoStats ? { hypoStats: params.hypoStats } : {}),
    }),
    signal: params.signal ?? null,
  });

  // SA-2: «unavailable» приходит без x-ai-quota-used — на стриминговом пути
  // без этой ветки отметка терялась.
  if (typeof response.headers.has === 'function'
    && (response.headers.has('x-ai-quota-used') || response.headers.get('x-ai-quota-status') === 'unavailable')) {
    useAiLimitStore.getState().syncFromHeaders(response.headers);
  }

  if (response.status === 404) {
    _streamUnavailableUntil = Date.now() + 60_000;
    throw new Error('STREAM_FALLBACK');
  }

  if (response.status === 401) throw new Error('AUTH_REQUIRED');
  // E-1: Distinguish GLOBAL_LIMIT (project-wide cap, daily limit refunded by
  // server) from DAILY_LIMIT (per-user cap). Without this, a GLOBAL_LIMIT 429
  // corrupts the client's daily-limit state (sets remaining=0 permanently).
  if (response.status === 429) {
    let errorKind = 'RATE_LIMIT';
    const retryAfter = response.headers.get('Retry-After');
    const retrySec = retryAfter ? parseInt(retryAfter, 10) : NaN;
    try {
      const body = await response.json();
      const code = extractErrorCode(body);
      if (code === 'GLOBAL_LIMIT') errorKind = 'GLOBAL_LIMIT';
      if (code === 'DAILY_LIMIT') errorKind = 'DAILY_LIMIT';
      if (code === 'RATE_LIMIT') {
        errorKind = !isNaN(retrySec) && retrySec > 0 ? `RATE_LIMIT:${retrySec}` : 'RATE_LIMIT';
      }
      if (code === 'REASONING_LIMIT') errorKind = 'REASONING_LIMIT';
    } catch {
      if (!isNaN(retrySec) && retrySec > 0) {
        errorKind = `RATE_LIMIT:${retrySec}`;
      }
    }
    throw new Error(errorKind);
  }
  if (response.status === 503) {
    // Only OUR "could not check the limit" 503 carries the code. A bare 503 from
    // nginx or the provider is still an upstream outage, as it was before S-15.
    let code: string | undefined;
    try { code = extractErrorCode(await response.clone().json()); } catch { /* not json */ }
    throw new Error(code === 'SERVICE_UNAVAILABLE' ? 'SERVICE_UNAVAILABLE' : 'UPSTREAM');
  }
  if (response.status === 502 || response.status === 504) {
    // Хвост Н-6: сервер называет отказ поставщика по оплате (402) кодом UPSTREAM_QUOTA.
    let code: string | undefined;
    try { code = extractErrorCode(await response.clone().json()); } catch { /* nginx/не json */ }
    throw new Error(code === 'UPSTREAM_QUOTA' ? 'UPSTREAM_QUOTA' : 'UPSTREAM');
  }
  if (!response.ok) {
    // Сервер отвечает кодом в теле; без разбора человек видит «произошла
    // ошибка» на несколько разных случаев, из которых часть он может исправить
    // сам: согласие не дано, лимит, неверный размер запроса.
    let code = 'SERVER_ERROR';
    try {
      const body = await response.clone().json();
      code = extractErrorCode(body) ?? 'SERVER_ERROR';
    } catch { /* тело не JSON или стрим уже начат — остаётся SERVER_ERROR */ }
    throw new Error(code);
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let fullText = '';

  try {
   while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    if (text) {
      fullText += text;
      // Parse reasoning/answer sections from stream. DeepSeek exposes thinking
      // in three shapes, handled in priority order:
      //  1. <think>…</think> inline tags (reasoning models via OpenRouter)
      //  2. <reasoning>…</reasoning><answer>…</answer> XML
      //  3. markdown headers ХОД МЫСЛИ: … ОТВЕТ: …
      const thinkMatch = fullText.match(/<think>([\s\S]*?)(<\/think>|$)/i);
      const reasoningMatch = fullText.match(/(?:\/\/)?<reasoning>([\s\S]*?)(<\/reasoning>|$)/i);
      const answerMatch = fullText.match(/<\/reasoning>\s*(?:\/\/)?<answer>([\s\S]*?)(<\/answer>|$)/i);
      // Маркеры ищутся только как отдельные строки. Сервер пишет их именно так
      // ('ХОД МЫСЛИ:\n' и '\n\nОТВЕТ:\n'), а поиск по вхождению обрезал бы
      // обычную реплику: «интересный ход мысли… ответ: попробуй» — фраза, для
      // разговора с психологом совершенно рядовая, — превратилась бы в
      // скрытые размышления плюс огрызок ответа.
      const MD_REASONING_LINE = /^ХОД МЫСЛИ:\s*$/im;
      const MD_ANSWER_LINE = /^ОТВЕТ:\s*$/im;
      const mdReasoningIdx = fullText.search(MD_REASONING_LINE);
      const mdAnswerIdx = fullText.search(MD_ANSWER_LINE);

      let reasoningText: string | null = null;
      let answerText: string;

      if (thinkMatch) {
        reasoningText = thinkMatch[1]!.trim();
        // answer is whatever follows the closing </think>
        const after = fullText.split(/<\/think>/i)[1];
        answerText = after !== undefined ? after.trim() : '';
      } else if (reasoningMatch) {
        reasoningText = reasoningMatch[1]!.trim();
        answerText = answerMatch ? answerMatch[1]!.trim() : '';
      } else if (mdReasoningIdx >= 0) {
        const reasoningStart = mdReasoningIdx + fullText.slice(mdReasoningIdx).match(MD_REASONING_LINE)![0].length;
        const reasoningEnd = mdAnswerIdx > mdReasoningIdx ? mdAnswerIdx : fullText.length;
        reasoningText = fullText.slice(reasoningStart, reasoningEnd).trim();
        answerText = mdAnswerIdx > mdReasoningIdx
          ? fullText.slice(mdAnswerIdx).replace(MD_ANSWER_LINE, '').trim()
          : '';
      } else {
        // LX-1: Inline leak — "ОТВЕТ:" present without "ХОД МЫСЛИ:" prefix.
        // The model dumped CoT into content; split at "ОТВЕТ:" line.
        const hasAnswerMarker = mdAnswerIdx >= 0;
        if (hasAnswerMarker) {
          const answerIdx = mdAnswerIdx;
          if (answerIdx > 0) {
            reasoningText = fullText.slice(0, answerIdx).trim();
            answerText = fullText.slice(answerIdx).replace(MD_ANSWER_LINE, '').trim();
          } else {
            reasoningText = null;
            answerText = fullText;
          }
        } else {
          // No reasoning markers yet — show raw text as answer
          reasoningText = null;
          answerText = fullText;
        }
      }
      params.onChunk(answerText, reasoningText || null);
    }
   }
  } catch (e) {
    // AppUser pressed Stop — keep whatever streamed so far instead of erroring.
    if (params.signal?.aborted) return fullText;
    throw e;
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }

  return fullText;
}

export async function callableChat(params: {
  personaId: string;
  customSystemPrompt?: string | undefined;
  messages: AIMessage[];
  documentContent?: string | undefined;
  userPortrait?: string | null | undefined;
  memoryContext?: string | null | undefined;
  noteScope?: NoteScope | undefined;
  /** PR-10: род автора, посчитанный по текстам хода (только Редактор). */
  authorGender?: 'm' | 'f' | undefined;
  responseLength?: 'short' | 'standard' | 'detailed' | undefined;
  reasoning?: boolean | undefined;
  callType?: 'auto_name' | 'follow_up' | 'query_expand' | undefined;
  /** DLG-Q3: кризисный ход — сигнал уезжает отдельным полем, не текстом в контексте. */
  crisis?: boolean | undefined;
  /** Разбор 18.11: счётчики подбора опор — только в журнал сервера. */
  hypoStats?: HypoStats | undefined;
  /** SB-4: уход со страницы должен обрывать и этот путь, не только стрим. */
  signal?: AbortSignal | undefined;
}): Promise<string> {
  const result = await AIService.chat({
    personaId: params.personaId,
    customSystemPrompt: params.customSystemPrompt,
    messages: params.messages.map(({ role, content }) => ({ role, content })),
    documentContent: params.documentContent,
    userPortrait: params.userPortrait,
    memoryContext: params.memoryContext,
    noteScope: params.noteScope,
    authorGender: params.authorGender,
    responseLength: params.responseLength,
    reasoning: params.reasoning,
    callType: params.callType,
    crisis: params.crisis,
    ...(params.hypoStats ? { hypoStats: params.hypoStats } : {}),
  }, params.signal ? { signal: params.signal } : undefined);


  if (!result.ok) {
    // Отмена по уходу со страницы — не поломка: тот же 'ABORTED', что и у
    // кнопки «стоп», иначе ушедший чат показывал бы ошибку на пустом месте.
    if (params.signal?.aborted) throw new Error('ABORTED');
    if (result.error === 'DAILY_LIMIT') throw new Error('DAILY_LIMIT');
    if (result.error === 'GLOBAL_LIMIT') throw new Error('GLOBAL_LIMIT');
    if (result.error === 'REASONING_LIMIT') throw new Error('REASONING_LIMIT');
    if (result.error === 'AUTH_REQUIRED') throw new Error('AUTH_REQUIRED');
    if (result.error === 'RATE_LIMIT') throw new Error('RATE_LIMIT');
    if (result.error === 'UPSTREAM') throw new Error('UPSTREAM');
    // Н-6: лимит/оплата у поставщика — своим кодом, иначе «ошибка сервера».
    if (result.error === 'UPSTREAM_QUOTA') throw new Error('UPSTREAM_QUOTA');
    // S-40: коды согласия — состояние с подсказкой в чате, как и на стриме;
    // иначе прямой callable-путь показывал «техническую ошибку» без маршрута.
    if (result.error === 'AI_CONSENT_REQUIRED' || result.error === 'INDEXING_CONSENT_REQUIRED') throw new Error(result.error);
    // X-2: отказ проверки формулировки — не «попробуй позже», и на callable-пути тоже.
    if (result.error === 'DISALLOWED_PHRASE') throw new Error('DISALLOWED_PHRASE');
    throw new Error('SERVER_ERROR');
  }

  return result.text;
}

export function extractReasoning(text: string): string | undefined {
  // 1. <think> tags
  const think = text.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
  if (think) {
    const r = think[1]!.trim();
    return r || undefined;
  }
  // 2. XML tags: <reasoning>...</reasoning>
  const xml = text.match(/(?:\/\/)?<reasoning>([\s\S]*?)(?:<\/reasoning>|$)/i);
  if (xml) {
    const r = xml[1]!.trim();
    return r || undefined;
  }
  // 3. Markdown header: ХОД МЫСЛИ: ... (until ОТВЕТ: or end)
  const md = text.match(/(?:^|\n)ХОД МЫСЛИ:\s*([\s\S]*?)(?=(?:^|\n)ОТВЕТ:|$)/i);
  if (md) {
    const r = md[1]!.trim();
    return r || undefined;
  }
  // 4. Standalone "ОТВЕТ:" line without "ХОД МЫСЛИ:" prefix: everything before is reasoning
  const answerLineMatch = text.match(/(?:^|\n)ОТВЕТ:\s*/);
  if (answerLineMatch && answerLineMatch.index !== undefined && answerLineMatch.index > 0) {
    const r = text.slice(0, answerLineMatch.index).trim();
    return r || undefined;
  }
  return undefined;
}

export function extractAnswer(text: string): string {
  // 1. <think>...</think> — answer is what follows the closing tag
  if (/<\/think>/i.test(text)) {
    const after = text.split(/<\/think>/i)[1];
    if (after !== undefined) return after.trim();
  }
  if (/<think>/i.test(text)) {
    // Only opened <think>, no closing tag — stream aborted during reasoning
    return '';
  }

  // 2. XML tags: <answer>...</answer>
  const answerMatch = text.match(/(?:\/\/)?<answer>([\s\S]*?)(?:<\/answer>|$)/i);
  if (answerMatch) {
    return answerMatch[1]!.trim();
  }
  if (/(?:\/\/)?<reasoning>/i.test(text) && !/(?:\/\/)?<answer>/i.test(text)) {
    // Only reasoning XML tags present, no answer
    const stripped = text.replace(/(?:\/\/)?<\/?reasoning>[\s\S]*?(?:<\/reasoning>|$)/gi, '').trim();
    return stripped;
  }

  // 3. Markdown: ХОД МЫСЛИ: ... ОТВЕТ: ...
  if (/(?:^|\n)ХОД МЫСЛИ:/i.test(text)) {
    const mdAnswerMatch = text.match(/(?:^|\n)ОТВЕТ:\s*([\s\S]*?)$/i);
    if (mdAnswerMatch) {
      return mdAnswerMatch[1]!.trim();
    }
    // "ХОД МЫСЛИ:" with no "ОТВЕТ:" means the model produced only reasoning
    return '';
  }

  // 4. Standalone "ОТВЕТ:" line at line start
  const standaloneAnswerMatch = text.match(/(?:^|\n)ОТВЕТ:\s*([\s\S]*?)$/);
  if (standaloneAnswerMatch && standaloneAnswerMatch.index !== undefined && standaloneAnswerMatch.index > 0) {
    return standaloneAnswerMatch[1]!.trim();
  }

  // 5. Normal text with no markers
  return text.trim();
}
