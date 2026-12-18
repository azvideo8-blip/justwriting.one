import { getLocalDb } from '../../../../core/storage/localDb';
import { AIEmbeddingService } from '../AIEmbeddingService';
import { cosineSimilarity } from '../../../../shared/utils/vectorMath';
import { reportError } from '../../../../shared/errors/reportError';
import { formatDateYYYYMMDD } from './corpusStats';
import { loadAnalysedIds } from '../../utils/retrieval/docSnapshot';
import { isExcludedFromAI } from '../../utils/isExcludedFromAI';
import { ARCHIVE_COUNT_MARK, ARCHIVE_LOOKUP_MARK, ARCHIVE_TURN_MARK } from '../../../../shared/ai/archiveAnswerRule';

/**
 * Хроника по вопросу (стенд ai-memory-base-fable-2026-11).
 *
 * Вопрос о прошлом («когда впервые», «как менялось», «что я решила», «всё про X»,
 * да и просто «сколько весил пёс в июне») раньше получал три куска лёгкого
 * поиска либо десять заметок полного — по близости, вперемешку по датам. На
 * стенде нужная заметка стояла в первой тройке по вектору у 37 % вопросов, в
 * первых сорока — у 83 %: база ответ знала, но в ход он не доезжал.
 *
 * Здесь нет ни одного вызова модели: берётся вектор реплики, уже посчитанный
 * ходом, и векторы заметок из IndexedDB. Из заметок в ход идёт только дословный
 * текст (кусок или отрывок) — новых выводов о человеке блок не делает.
 *
 * Хроника включается не на любой вопрос (решение владельца 10.11): только на
 * вопрос о своих записях или прошлом — явные формулировки ниже, названный
 * человек или период, либо вопрос с глаголом прошедшего времени. Прочие
 * реплики («что мне делать с этой тревогой?») идут как в 0.11.8 — три куска
 * лёгкого поиска.
 */

export type ChronicleMode = 'first' | 'evolution' | 'decision' | 'all' | 'fact';

const B = '(?:^|[^а-яёa-z0-9])';
const MODE_PATTERNS: Array<[Exclude<ChronicleMode, 'fact'>, RegExp]> = [
  ['first', new RegExp(`${B}(впервые|в первый раз|первый раз|с каких пор|с какого времени|когда (я |у меня )?(начал|появил|стал))`, 'i')],
  ['evolution', new RegExp(`${B}как[^.?!]{0,60}(менял|изменил|изменял|развивал|складывал)|${B}(динамик|эволюци)`, 'i')],
  ['decision', new RegExp(`${B}(что|как|о ч[её]м|к какому сроку|какое правило)[^.?!]{0,40}(решил|пообещал|обещал|договорил|постановил|завел|завёл|определи)|${B}чем[^.?!]{0,20}(закончил|кончил)`, 'i')],
  ['all', new RegExp(`${B}(вс[её]|все)\\s+(что\\s+)?(про|о|об|записи|заметки|упоминания)(?![а-яё])|${B}что[^.?!]{0,20}(писал|записан|записыв)[^.?!]{0,12}(про|о|об)(?![а-яё])|${B}собери\\s+вс[её]`, 'i')],
];
// Вопрос как таковой: знак вопроса либо вопросительное слово в начале реплики.
const QUESTION_RE = /\?\s*$|^\s*(что|когда|как|какой|какая|какое|какие|сколько|где|кто|чем|кому|о ч[её]м|к какому|с кем|зачем|почему)(?![а-яё])/i;
// Глагол прошедшего времени: вопрос о прошлом («сколько весил пёс», «какой
// торт я везла»). Советы и настоящее время («что мне делать», «что говорит
// брат») сюда не попадают — для них нужен названный человек или период.
// Глагол на -л/-ла/-ли — прошедшее время. Ловит и существительные и союзы («цели»,
// «дела», «если»), поэтому советы отсекаются отдельно, по форме вопроса.
// 0.11.12: требование местоимения рядом (ревью 0.11.10) отрезало вопросы о фактах
// без подлежащего («сколько весил пёс, когда его взвешивали…») — стенд −5 п.
const PAST_VERB_RE = /(?:^|[^а-яё])[а-яё]+л(?:а|о|и)?(?![а-яё])/i;
// Совет и «как быть»: «что/как (мне) <неопределённая форма>», «посоветуй/подскажи/помоги».
const ADVICE_RE = /(?:^|[^а-яё])(?:(?:что|как)\s+(?:же\s+)?(?:мне\s+|нам\s+)?[а-яё]+(?:ть|ться|ти)(?![а-яё])|посоветуй|подскажи|помоги)/i;

/** Режим хроники для реплики; null — реплика не вопрос о записях или прошлом.
 *  `signals` — названный человек (имя или роль) и названный период хода. */
export function chronicleModeOf(text: string, signals?: { person?: boolean; period?: boolean }): ChronicleMode | null {
  for (const [mode, re] of MODE_PATTERNS) if (re.test(text)) return mode;
  if (!QUESTION_RE.test(text)) return null;
  return signals?.person || signals?.period || (PAST_VERB_RE.test(text) && !ADVICE_RE.test(text)) ? 'fact' : null;
}

// AQ-1/AQ-2 (аудит 12.12-2, Н-1): тип вопроса решается только по самому вопросу —
// последнему предложению со знаком вопроса (или реплике, которая начинается с
// вопросительного слова и не кончается «!»). Утверждение с вопросом в конце («Я стала
// реже звонить маме. Это плохо?») и восклицание («Сколько раз я просила…!») — не счёт.
// Граница фразы — знак, пробел и заглавная: точки в «01.11», «2025 г.», «т.е.» фразу не рвут.
const SENTENCE_SPLIT_RE = /(?<=[.?!])\s+(?=[A-ZА-ЯЁ«"])/;
function questionPart(text: string): string | null {
  const asked = text.split(SENTENCE_SPLIT_RE).map(s => s.trim()).filter(s => s.endsWith('?'));
  if (asked.length > 0) return asked[asked.length - 1]!;
  if (/!\s*$/.test(text)) return null;
  return QUESTION_RE.test(text) ? text.trim() : null;
}
// Счёт — только при вопросительном слове счёта: «сколько» с признаком суммы или периода,
// либо «с кем / где / кого … чаще / реже». «Сколько дней прошло» и «на сколько месяцев» —
// справка о сроке, не счёт.
const COUNT_RE = new RegExp(`${B}сколько(?![а-яё])[^.?!]{0,40}(${B}(раз|всего|в сумме|в общей сложности|в среднем)(?![а-яё])|${B}за\\s+(эт[уо]т?|т[уо]т?|прошл[а-яё]+\\s+)?[а-яё0-9]|потрат|заплат|отлож|накопил|заработ)|${B}(с кем|кого|где|куда|когда|чего|что|как(ой|ую|ие|ое))(?![а-яё])[^.?!]{0,30}${B}(чаще|реже)(?![а-яё])`, 'i');
// Справка — вопрос о дате, числе, имени, месте.
const LOOKUP_START_RE = /^\s*(когда|в как(ой|ом|ую|ие)|как(ой|ая|ое|ие|ую|им)|сколько|где|куда|откуда|кто|кому|кого|с кем|как звали|на сколько|во сколько|по каким)(?![а-яё])/i;
const LOOKUP_OR_RE = /\sили\s[^.?!]*\?\s*$/i;
// Вопрос о смысле и вине — не справка и не счёт.
const MEANING_RE = /(?:^|[^а-яё])(почему|зачем|что со мной|что (это )?значит|как (ты )?думаешь|разбер|может,? я)(?![а-яё])|(?:^|[^а-яё])(неправ|виноват)/i;
// Вопрос со «сколько» — о записях, только если в нём есть период или предмет (решение
// владельца 15.12, после четырёх кругов словаря упрёков: «тебе/тебя», глаголы речи —
// каждый раз мимо). Период: «в ноябре», «за осень», «этой весной». Предмет: слово после
// предлога, кроме местоимений («в бассейн», «на ремонт», «про бывшего»; не «с тобой»,
// «про это»), или существительное сразу за «сколько» («сколько книг»), или деньги/сумма.
// Без них «сколько раз» — о самом разговоре («Я тебе сколько раз говорила…?») — ни счёт,
// ни справка. «Сколько можно / ещё» — всегда о разговоре. Остальное «сколько» («Сколько мне
// было лет, когда…») — справка, как было (ревью 0.11.56).
// Аудит 0.11.56 (владелец 16.12): о разговоре — только при обращении к ИИ (ты/вы).
// «Сколько раз я ела пиццу?», «Сколько раз болела голова?» — без предлога, но это счёт.
// Предмет латиницей («про gym») — тоже предмет; «о нём», «на всё» — местоимения.
// Аудит 0.11.57: при обращении латиница — предмет и без предлога («смотрела Netflix»);
// «на это» — не период. «Этот сериал» от «эту тему» (упрёк) по словам не отличить — не берём.
const PRONOUN = '(?:тебе|тебя|тобой|ты|вам|вас|вами|вы|меня|мне|мной|нас|нам|нами|себе|себя|собой|это|этом|этого|этому|том|того|тому|нему|него|нём|нем|ней|неё|нее|них|ним|ними|чём|чем|кого|кому|ком|что|чего|всё|все(?=\\s+(?:это|эти|этом|этим|то)(?![а-яё]))|всех|всем)';
// AC (аудит 0.11.58): пять выпусков подряд правка одного регэкспа чинила случай и ломала
// соседний. Теперь вопрос сначала приводится к остатку — собственным словам человека
// (`ownWords`: без цитат, прямой речи и обращения по имени), и обращение, период и предмет
// ищутся ТОЛЬКО в остатке. Ворота — корпус `__tests__/answerKind.corpus.test.ts`: любая
// правка ниже проверяется на нём целиком.
const PREP = '(?:в|во|на|к|ко|с|со|про|о|об|обо|у|из|от|по|для|до|за|без|при|после|перед|между|над|под)';
// След снятой цитаты: после предлога она — названный предмет («про «Орбиту»», «в «Ашан»»).
const QUOTED = '⟨⟩';
// Парные кавычки: «…», „…“, “…”, "…"; апострофы — только вокруг слов («'ты опоздала'»,
// не «don't»).
const PAIRED_QUOTE_RE = /[«„“"][^«»„“”"]*[»“”"]|(?<![а-яёa-z])['‘][^'‘’]*['’](?![а-яёa-z])/gi;
// Незакрытая кавычка — цитата до конца фразы.
const OPEN_QUOTE_RE = /(?:[«„“"]|(?<![а-яёa-z])['‘]).*$/i;
// Прямая речь без кавычек: «повторяла: stop» (двоеточие с пробелом; «10:30» не трогает).
// Только после «сколько раз»: двоеточие перед вопросом («Скажи честно: сколько раз…»)
// — не речь, иначе срезается сам вопрос (ревью 0.11.59).
const COLON_SPEECH_RE = /(сколько\s+раз[^:]*):\s.*$/i;
// Обращение по имени — одно слово, отбитое запятыми: «Claude, …», «…, Клод?», «…, Claude, …».
// Слово-период («…, кстати, вчера?») — не обращение: иначе срезается вместе с периодом.
// Одиночные слова периода. Аудит 0.11.59 (Н-2): время суток и «недавно» — тоже период.
const PERIOD_WORD = '(?:вчера|позавчера|сегодня|весной|летом|осенью|зимой|утром|днём|днем|вечером|ночью|недавно)(?![а-яё])';
const NOT_PERIOD_WORD = `(?!${PERIOD_WORD})`;
const VOCATIVE_RE = new RegExp(`^\\s*${NOT_PERIOD_WORD}[а-яёa-z-]+\\s*,|,\\s*${NOT_PERIOD_WORD}[а-яёa-z-]+\\s*(?=[,?!.]|$)`, 'gi');
function ownWords(q: string): string {
  // Аудит 0.11.59 (Н-1): пары снимаются, пока строка меняется — сначала внутренняя „…“,
  // затем внешняя «…»; за один проход внешняя оставалась незакрытой и резала хвост.
  let s = q;
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(PAIRED_QUOTE_RE, ` ${QUOTED} `); }
  return s.replace(OPEN_QUOTE_RE, ` ${QUOTED}`)
    .replace(COLON_SPEECH_RE, '$1 ').replace(VOCATIVE_RE, ' ');
}
const MONTH = 'январ|феврал|март|апрел|ма[йея]|июн|июл|август|сентябр|октябр|ноябр|декабр';
// «Это/тот/прошлый» + слово о времени — период («в это воскресенье», «за это время»);
// без такого слова «это» — местоимение («на это всё»).
const DEMONSTRATIVE = '(?:эт[а-яё]+|прошл[а-яё]+|позапрошл[а-яё]+|последн[а-яё]+|т(?:[оауе]|от|ом|ой|ех|ого))';
const TIME_NOUN = 'весн|лет|осен|зим|недел|месяц|год|дн|день|утр|вечер|ноч|врем|выходн|праздник|каникул|понедельник|вторник|сред[аеуыо]|четверг|пятниц|суббот|воскресень';
// «в ту пору», «в тот же день» — период; «на то же самое», «на то что …» — нет (аудит 0.11.59, Н-2 Qoder:
// ревью 0.11.59 сузило «т[уоа]т» до слов о времени и потеряло «в ту пору/поездку»).
const PERIOD_RE = new RegExp(`(?:^|[^а-яё])((в|во|за|на|с|со|до|к|по|после|перед)\\s+(${MONTH}|эт(?!о(?![а-яё]))[оиу]|прошл|позапрошл|последн|т[уоа]т?\\s+(?!(?:же\\s+)?сам[а-яё]*(?![а-яё])|(?:что|чтобы|как|когда|где)(?![а-яё]))(?:же\\s+)?[а-яё]{3,}|той|выходн|праздник|\\d)|${DEMONSTRATIVE}\\s+(${TIME_NOUN})|${PERIOD_WORD})`, 'i');
// Предмет: слово после предлога (не местоимение), цитата после предлога, существительное
// сразу за «сколько», деньги/сумма, слово латиницей («смотрела Netflix» — имя и цитата
// латиницей до сюда не доходят, их снимает `ownWords`).
const SUBJECT_RE = new RegExp(`(?:^|[^а-яё])(${PREP}\\s+(?:(?!${PRONOUN}(?![а-яё]))[а-яёa-z]{3,}|${QUOTED})|сколько\\s+(?!(раз|можно|ещё|еще|же|ж|бы|${PRONOUN})(?![а-яё]))[а-яё]{3,}|[a-z]{3,}|потрат|заплат|отлож|накопил|заработ|всего|в сумме|в среднем)`, 'i');
const SKOLKO_RAZ_RE = /(?:^|[^а-яё])сколько\s+раз(?![а-яё])/i;
const SKOLKO_MOZHNO_RE = /(?:^|[^а-яё])сколько(\s+раз)?(\s+мне)?\s+(можно|ещё|еще)(?![а-яё])/i;
const ADDRESS_RE = /(?:^|[^а-яё])(ты|тебе|тебя|тобой|вы|вам|вас|вами)(?![а-яё])/i;
function aboutConversation(q: string): boolean {
  const rest = ownWords(q);
  if (SKOLKO_MOZHNO_RE.test(rest)) return true;
  return SKOLKO_RAZ_RE.test(rest) && ADDRESS_RE.test(rest) && !PERIOD_RE.test(rest) && !SUBJECT_RE.test(rest);
}
// Обзор «какие записи / все заметки про …» с названным человеком хроника видит как `fact`.
const OVERVIEW_RE = /(?:^|[^а-яё])(как(ие|ую|ой)|вс[её]|все)(?![а-яё])[^.?!]{0,20}(запис|замет|упоминани)/i;

/** Тип вопроса для строк правила хода (AQ-1/AQ-2). Обзор и «как менялось» — ни то ни другое. */
export function answerKindOf(text: string, mode: ChronicleMode): { count: boolean; lookup: boolean } {
  const none = { count: false, lookup: false };
  if (mode === 'all' || mode === 'evolution') return none;
  const q = questionPart(text);
  if (!q || OVERVIEW_RE.test(q) || MEANING_RE.test(q) || ADVICE_RE.test(q) || aboutConversation(q)) return none;
  return {
    count: COUNT_RE.test(q),
    lookup: mode === 'first' || mode === 'decision' || LOOKUP_START_RE.test(q) || LOOKUP_OR_RE.test(q),
  };
}

export interface ChronicleNote {
  id: string;
  at: number;
  title: string;
  chunks: string[];
  vectors: number[][];
}

/** Порог близости кандидата. Ниже лёгкого поиска (0.5): строка хроники короткая,
 *  а эталонные заметки стенда имели медиану косинуса 0.56 и 10-й перцентиль 0.38. */
export const CHRONICLE_FLOOR = 0.4;
/** Сколько заметок идёт полным куском (вместо трёх у лёгкого поиска). */
export const FOCUS_NOTES = 6;
export const FOCUS_NOTES_FACT = 8;
export const CHRONICLE_MAX_LINES = 25;

/**
 * Вторая версия подачи (флаг `answer_chronicle_v2`, стенд ai-answer-chronicle-fable-2026-11).
 * Скольким лучшим заметкам, нарезанным на несколько кусков, дать второй по
 * близости кусок. Замер ×52 вопроса: 2 заметки — «факт в контексте» 79 → 86 %
 * при росте контекста на 6,5 %; 3 заметки дают те же 86 % и +9 % знаков.
 * `excerptMax` — длина дословного отрывка строки ленты: 240 → 480 знаков (09.12, тот же стенд):
 * «факт в контексте» 86 → 89 %, «заметка есть, факта нет» 8 → 4 %, знаков +18 %; 360 — 88 %.
 * Объект, а не константа: стенд меняет числа на время замера (H_V2_TUNE).
 */
export const CHRONICLE_V2 = { secondChunkNotes: 2, excerptMax: 480 };

/**
 * Куски заметки нарезаны с перекрытием (chunkText) и рвутся посреди предложения:
 * склеенные через перевод строки, они давали повтор и обрыв («Записываю, потому что
 * там?». Я сказала…») — отрывок кончался на фразе-заголовке, а сам ответ стоял после неё.
 * Соседние куски сшиваются по перекрытию, несоседние идут через перевод строки.
 */
export function contiguousText(chunks: readonly string[], indices: readonly number[]): string {
  const idx = [...new Set(indices)].filter(i => i >= 0 && i < chunks.length).sort((a, b) => a - b);
  const runs: string[] = [];
  let prev = -2;
  for (const i of idx) {
    const next = chunks[i] ?? '';
    if (i === prev + 1 && runs.length > 0) {
      const cur = runs[runs.length - 1]!;
      let k = Math.min(cur.length, next.length);
      while (k > 0 && !cur.endsWith(next.slice(0, k))) k--;
      runs[runs.length - 1] = k >= 20 ? cur + next.slice(k) : `${cur} ${next}`;
    } else runs.push(next);
    prev = i;
  }
  return runs.join('\n');
}

const STOP = new Set(['когда', 'впервые', 'первый', 'менялось', 'менялись', 'менялась', 'менялся', 'записи', 'заметки', 'писала', 'писал', 'решила', 'решил', 'моего', 'моему', 'своего', 'этого', 'потом', 'тогда', 'было', 'была', 'были', 'чтобы', 'какой', 'какая', 'какие', 'сколько', 'меня', 'себе']);

/** Основы значимых слов реплики: по ним выбирается дословный отрывок строки. */
export function queryStems(text: string): string[] {
  const words = text.toLowerCase().replace(/ё/g, 'е').match(/[а-яa-z0-9]{4,}/g) ?? [];
  return [...new Set(words.filter(w => !STOP.has(w)).map(w => w.slice(0, Math.max(4, w.length - 2))))];
}

/** Дословный отрывок куска: предложение с наибольшим числом слов вопроса и следующие за ним. */
export function pickExcerpt(chunk: string, stems: string[]): string {
  const sentences = chunk.split(/(?<=[.!?…])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  if (sentences.length === 0) return '';
  let best = 0;
  let bestHits = 0;
  sentences.forEach((s, i) => {
    const l = s.toLowerCase().replace(/ё/g, 'е');
    const hits = stems.filter(st => l.includes(st)).length;
    if (hits > bestHits) { bestHits = hits; best = i; }
  });
  let out = sentences[best] ?? '';
  const max = CHRONICLE_V2.excerptMax;
  for (let i = best + 1; i < sentences.length && out.length + 1 + (sentences[i]?.length ?? 0) <= max; i++) out += ` ${sentences[i]}`;
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

export interface ChronicleResult {
  block: string;
  ids: string[];
  /** Даты записей хроники (YYYY-MM-DD) — законные ответы на «когда впервые». */
  dates: string[];
}

/**
 * Чистая сборка блока. `forcedIds` — заметки, которые обязаны войти независимо
 * от близости (совпадение по имени человека); `skipFocusIds` — уже показанные
 * полным текстом (полный поиск), их кусок второй раз не кладётся.
 */
export function buildTopicChronicle(input: {
  text: string;
  mode: ChronicleMode;
  turnEmb: number[];
  notes: ChronicleNote[];
  corpus: { total: number; from: string; to: string };
  forcedIds?: Set<string> | undefined;
  skipFocusIds?: Set<string> | undefined;
  withFocus: boolean;
  /** Вторая версия подачи; без неё блок как в 0.11.10, кроме отрывков ленты (длина и сшивка кусков — общие). */
  v2?: boolean | undefined;
  /** Флаг `answer_lookup_rule` (AQ-2): метка справки. Строка счёта (AQ-1) — всем с v2. */
  lookupRule?: boolean | undefined;
}): ChronicleResult | null {
  const { text, mode, turnEmb, notes, corpus, forcedIds, skipFocusIds, withFocus, v2, lookupRule } = input;
  const stems = queryStems(text);
  const scored = notes.map(n => {
    let score = -1;
    let chunk = 0;
    // Второй по близости кусок той же заметки (-1 — заметка из одного куска).
    let second = -1;
    let secondScore = -1;
    n.vectors.forEach((v, i) => {
      const s = cosineSimilarity(turnEmb, v);
      if (s > score) { second = chunk; secondScore = score; score = s; chunk = i; }
      else if (s > secondScore) { second = i; secondScore = s; }
    });
    if (secondScore < 0) second = -1;
    return { n, score, chunk, second };
  }).filter(c => c.n.chunks.length > 0)
    .sort((a, b) => b.score - a.score);

  let shownAll = 0;
  let timeline: typeof scored = [];
  if (mode !== 'fact') {
    const forced = scored.filter(c => forcedIds?.has(c.n.id));
    const byScore = scored.filter(c => c.score >= CHRONICLE_FLOOR && !forcedIds?.has(c.n.id));
    shownAll = forced.length + byScore.length;
    timeline = [...forced, ...byScore].slice(0, CHRONICLE_MAX_LINES).sort((a, b) => a.n.at - b.n.at);
  }

  const focusCount = mode === 'fact' ? FOCUS_NOTES_FACT : FOCUS_NOTES;
  let focus: typeof scored = [];
  if (withFocus && mode === 'evolution' && timeline.length > focusCount) {
    // «Как менялось» — это этапы: полным куском идёт лучшая запись каждого отрезка
    // ленты, а не шесть самых похожих (они обычно из одного месяца).
    for (let i = 0; i < focusCount; i++) {
      const bucket = timeline.slice(Math.floor(i * timeline.length / focusCount), Math.floor((i + 1) * timeline.length / focusCount))
        .filter(c => !skipFocusIds?.has(c.n.id));
      const best = bucket.sort((a, b) => b.score - a.score)[0];
      if (best) focus.push(best);
    }
  } else if (withFocus) {
    focus = scored.filter(c => c.score >= CHRONICLE_FLOOR && !skipFocusIds?.has(c.n.id)).slice(0, focusCount);
  }
  const parts: string[] = [];
  // v2: длинная заметка отдаёт не один кусок, а два лучших. На стенде в каждом
  // третьем случае «заметка в контексте, а нужной фразы в куске нет» фраза стояла
  // во втором по близости куске той же заметки.
  const twoChunks = new Set(v2
    ? [...focus].sort((a, b) => b.score - a.score).filter(c => c.second >= 0).slice(0, CHRONICLE_V2.secondChunkNotes).map(c => c.n.id)
    : []);
  const shownChunks = new Map<string, Set<number>>();
  const focusText = (c: typeof scored[number]): string => {
    const best = c.n.chunks[c.chunk] ?? '';
    if (!twoChunks.has(c.n.id)) { shownChunks.set(c.n.id, new Set([c.chunk])); return best; }
    shownChunks.set(c.n.id, new Set([c.chunk, c.second]));
    const [a, b] = c.chunk < c.second ? [c.chunk, c.second] : [c.second, c.chunk];
    // Куски идут в порядке заметки; между несоседними — знак пропуска.
    return `${c.n.chunks[a] ?? ''}\n${b - a > 1 ? '[…]\n' : ''}${c.n.chunks[b] ?? ''}`;
  };
  if (focus.length > 0) {
    // Этапы — по датам; иначе лучший последним: ближе к вопросу (как в полном поиске, OPT-7).
    const ordered = mode === 'evolution' ? [...focus].sort((a, b) => a.n.at - b.n.at) : [...focus].reverse();
    const lines = ordered.map((c, i) =>
      `[#${c.n.id} · ${formatDateYYYYMMDD(c.n.at)}]\nЗаметка ${i + 1}: "${c.n.title || 'Без названия'}"\n${v2 ? focusText(c) : (c.n.chunks[c.chunk] ?? '')}`);
    parts.push(`[Возможно релевантные заметки]\n${lines.join('\n\n')}`);
  }

  if (mode !== 'fact') {
    if (timeline.length > 0) {
      const lines = timeline.map(c => {
        // У заметки, найденной по имени, лучший по вектору кусок может быть не про человека —
        // отрывок ищется по словам вопроса во всех кусках.
        const all = c.n.chunks.map((_, i) => i);
        let source = forcedIds?.has(c.n.id) ? contiguousText(c.n.chunks, all)
          : (c.n.chunks[c.chunk] ?? '');
        // v2: показанный полным куском текст в строке ленты не повторяется —
        // отрывок берётся из остальных кусков заметки.
        const shown = v2 ? shownChunks.get(c.n.id) : undefined;
        if (shown) {
          const rest = all.filter(i => !shown.has(i));
          // Заметка показана выше целиком — строка держит только место в ленте по датам.
          if (rest.length === 0) return `[#${c.n.id} · ${formatDateYYYYMMDD(c.n.at)}] «${c.n.title || 'Без названия'}»: текст выше.`;
          source = contiguousText(c.n.chunks, rest);
        }
        return `[#${c.n.id} · ${formatDateYYYYMMDD(c.n.at)}] «${c.n.title || 'Без названия'}»: дословно: ${pickExcerpt(source, stems)}`;
      });
      if (v2) {
        // Правила ответа ушли из шапки в системный промпт (ARCHIVE_ANSWER_RULE):
        // внутри ограды данных модель инструкции выполнять не обязана.
        parts.push(
          `[Хроника по вопросу — ${timeline.length} записей по датам, от ранней к поздней. `
          + `Подобраны поиском из ${corpus.total} заметок (${corpus.from} — ${corpus.to})`
          + (shownAll > timeline.length ? `, ещё ${shownAll - timeline.length} подходящих не поместились` : '')
          + `; это могут быть не все записи на тему — не называй список полным. `
          + `После «дословно:» — отрывок из самой заметки.]\n${lines.join('\n')}`,
        );
      } else parts.push(
        `[Хроника по вопросу — ${timeline.length} записей по датам, от ранней к поздней. `
        + `Подобраны поиском из ${corpus.total} заметок (${corpus.from} — ${corpus.to})`
        + (shownAll > timeline.length ? `, ещё ${shownAll - timeline.length} подходящих не поместились` : '')
        + `; это могут быть не все записи на тему — не называй список полным. `
        + `После «дословно:» — отрывок из самой заметки. `
        + `Дату называй по шапке строки. На «когда впервые» отвечай самой ранней записью, где это действительно есть; `
        + `на «как менялось» иди по датам.]\n${lines.join('\n')}`,
      );
    }
  }
  if (parts.length === 0) return null;
  if (v2) {
    // Метки типа — в том же абзаце, что метка хода. Обрезка длинного контекста режет
    // с начала и потерянные метки возвращает в начало (useAIChat, аудит 12.12-2 Н-3).
    const kind = answerKindOf(text, mode);
    parts.unshift([ARCHIVE_TURN_MARK, kind.count ? ARCHIVE_COUNT_MARK : null, kind.lookup && lookupRule ? ARCHIVE_LOOKUP_MARK : null].filter(Boolean).join('\n'));
  }
  const shown = [...focus, ...timeline];
  return {
    block: parts.join('\n\n'),
    ids: [...new Set(shown.map(c => c.n.id))],
    dates: [...new Set(timeline.map(c => formatDateYYYYMMDD(c.n.at)))],
  };
}

/** Обвязка над IndexedDB. null — блок не нужен или не собрался (тогда ход идёт прежним путём). */
export async function buildTopicChronicleBlock(deps: {
  text: string;
  turnEmb: number[] | undefined;
  db: Awaited<ReturnType<typeof getLocalDb>>;
  minTime: number | undefined;
  maxTime: number | undefined;
  /** Полный поиск уже положил свои заметки: их куски не дублируются, остаётся только хроника. */
  performedFullSearch: boolean;
  injectedDocumentIds: string[];
  /** Индекс векторов, если ход его уже поднял (X-5: сверка ключей стора — одна на ход). */
  allEmbeddings?: Awaited<ReturnType<typeof AIEmbeddingService.getAll>> | undefined;
  /** Имена людей вопроса как регулярные выражения по падежным формам (в т. ч. имя по роли). */
  nameRegexes?: RegExp[] | undefined;
  /** Флаг `answer_chronicle_v2`. Спрашивается только когда хроника нужна; сбой чтения — false. */
  v2Enabled?: (() => Promise<boolean>) | undefined;
  /** Флаг `answer_lookup_rule` (AQ-2). Сбой чтения — false. */
  lookupEnabled?: (() => Promise<boolean>) | undefined;
}): Promise<ChronicleResult | null> {
  const { text, turnEmb, db, minTime, maxTime, performedFullSearch, injectedDocumentIds, nameRegexes, allEmbeddings, v2Enabled, lookupEnabled } = deps;
  const mode = chronicleModeOf(text, {
    person: (nameRegexes?.length ?? 0) > 0,
    period: minTime !== undefined || maxTime !== undefined,
  });
  if (!mode || !turnEmb) return null;
  if (mode === 'fact' && performedFullSearch) return null;
  try {
    const [allEmb, docs, v2, lookupRule] = await Promise.all([
      allEmbeddings ?? AIEmbeddingService.getAll(),
      db.getAll('documents'),
      v2Enabled ? v2Enabled().catch(() => false) : false,
      lookupEnabled ? lookupEnabled().catch(() => false) : false,
    ]);
    const analysed = await loadAnalysedIds(); // TR-9
    const live = docs.filter(d => {
      if (isExcludedFromAI(d) || !analysed.has(d.id)) return false;
      const ts = d.lastSessionAt || d.firstSessionAt;
      if (!ts) return false;
      if (minTime !== undefined && ts < minTime) return false;
      if (maxTime !== undefined && ts > maxTime) return false;
      return true;
    });
    const embById = new Map(allEmb.map(e => [e.documentId, e]));
    const persons = nameRegexes ?? [];
    const notes: ChronicleNote[] = [];
    const forcedIds = new Set<string>();
    for (const d of live) {
      const e = embById.get(d.id);
      if (!e || !e.chunkTexts || e.chunkTexts.length === 0) continue;
      notes.push({ id: d.id, at: (d.lastSessionAt || d.firstSessionAt) as number, title: d.title, chunks: e.chunkTexts, vectors: e.vectors });
      if (persons.some(re => e.chunkTexts?.some(c => re.test(c)))) forcedIds.add(d.id);
    }
    const dates = live.map(d => (d.lastSessionAt || d.firstSessionAt) as number).sort((a, b) => a - b);
    const result = buildTopicChronicle({
      text, mode, turnEmb, notes,
      corpus: { total: live.length, from: formatDateYYYYMMDD(dates[0]), to: formatDateYYYYMMDD(dates[dates.length - 1]) },
      forcedIds,
      skipFocusIds: new Set(injectedDocumentIds),
      withFocus: !performedFullSearch,
      v2,
      lookupRule,
    });
    if (result) injectedDocumentIds.push(...result.ids);
    return result;
  } catch (e) {
    reportError(e, { action: '[useAIChatContext] topic chronicle failed' });
    return null;
  }
}
