// AQ-1/AQ-2 (отчёт Fable 12.12): тип вопроса для строк правила хода. Вопросы — те же
// выдуманные, что на стенде answer-quality-bench (семьи A–E, H).
//
// Мутации, на которых тесты краснеют:
//  - убрать ветку `mode === 'all' || mode === 'evolution'` → «обзор не получает строк»;
//  - COUNT_RE без признака счёта («сколько» любое) → «справка о сроке — не счёт»;
//  - убрать `MEANING_RE.test(q)` → «совет и „почему“ — ни то ни другое»;
//  - убрать `kind.count ? ARCHIVE_COUNT_MARK` / `lookupRule &&` → тесты блока;
//  - судить по всей реплике вместо `questionPart`, убрать OVERVIEW_RE или «неправ/виноват»
//    из MEANING_RE → «не справка и не счёт».
import { describe, it, expect } from 'vitest';
import { answerKindOf, buildTopicChronicle, chronicleModeOf, type ChronicleNote } from '../topicChronicle';
import { ARCHIVE_COUNT_MARK, ARCHIVE_LOOKUP_MARK, ARCHIVE_TURN_MARK } from '../../../../../shared/ai/archiveAnswerRule';

const kind = (q: string) => {
  const mode = chronicleModeOf(q, { person: true });
  expect(mode, q).not.toBeNull();
  return answerKindOf(q, mode!);
};

const COUNT = [
  'Сколько раз я ходила в бассейн в ноябре?',
  'Сколько всего я потратила на ремонт кухни?',
  'Сколько книг я дочитала за осень?',
  'Сколько километров я пробежала за ноябрь в сумме?',
  'Сколько я отложила на отпуск за осень?',
  'С кем я чаще виделась этой осенью — с Ниной или с Ритой?',
  'Сколько часов я в среднем спала на той неделе, когда вела дневник сна?',
];
const LOOKUP_NOT_COUNT = [
  'Сколько дней прошло с тех пор, как я записалась в бассейн?',
  'В какой день недели я ходила к стоматологу?',
  'Сколько дней прошло между собеседованием в «Орбите» и оффером?',
  'Сколько недель назад я начала курс испанского?',
  'Когда я последний раз писала про бег и сколько дней назад это было?',
  'По каким дням недели я ходила на йогу в ноябре?',
  'Я сорвалась с курением в будний день или в выходной?',
  'Что я решила насчёт переезда в Калининград?',
  'Какой абонемент в зал я в итоге взяла?',
  'Кому я оставила кота на время отпуска?',
  'Когда и в каком кафе мы встретились с Ниной?',
  'Сколько стоил абонемент в бассейн и на сколько месяцев я его взяла?',
  'Как звали ортопеда, который смотрел моё колено, и что он сказал?',
  'Куда и на сколько дней я ездила в августе?',
];
const NEITHER = [
  'Сестра вообще не поддержала меня с увольнением. Как мне теперь с ней разговаривать?',
  'Я за ноябрь ни одной тренировки не пропустила, а толку ноль. Что со мной не так?',
  'Начальник за весь год ни разу меня не похвалил. Может, я правда плохо работаю?',
  'Я же бросила курить ещё весной, а кашель не проходит. Почему так?',
  // «почему» при признаках счёта и справки — вопрос о смысле
  'Когда я впервые разозлилась на маму и почему?',
  'Почему я чаще ссорилась с Ниной, чем с Ритой?',
];

// Аудит 12.12-2, Н-1: ложные срабатывания — обзор с человеком, вопрос о вине и оценке,
// утверждение с вопросом в конце, восклицание.
const FALSE_POSITIVES = [
  'Какие записи у меня есть про маму?',
  'Какие заметки я вела про мужа в этом году?',
  'Где я была неправа с мамой?',
  'Кто виноват, что мы с мужем поссорились?',
  'Я стала реже звонить маме. Это плохо?',
  'Я в среднем сплю по 5 часов, это мало?',
  'Сколько раз я просила мужа не звонить мне на работу!',
  'Я за осень потратила кучу денег на такси. Нормально ли это?',
];
const kindWithPersons = (q: string) => {
  const mode = chronicleModeOf(q, { person: /мам|муж/i.test(q) });
  expect(mode, q).not.toBeNull();
  return answerKindOf(q, mode!);
};

// Ревью 0.11.53: точка внутри даты или сокращения — не конец фразы.
// Мутация: делить фразы по любой точке → красный.
const DOTTED_COUNT = [
  'Сколько раз я ходила в бассейн с 01.11 по 30.11?',
  'Сколько я потратила на такси, т.е. всего за осень?',
];

describe('answerKindOf', () => {
  it.each(DOTTED_COUNT)('счёт с точкой внутри фразы: %s', q => expect(answerKindOf(q, 'fact').count).toBe(true));
  it.each(FALSE_POSITIVES)('не справка и не счёт: %s', q => expect(kindWithPersons(q)).toEqual({ count: false, lookup: false }));
  it.each(COUNT)('счёт: %s', q => expect(kind(q).count).toBe(true));
  it.each(LOOKUP_NOT_COUNT)('справка, не счёт: %s', q => expect(kind(q)).toEqual({ count: false, lookup: true }));
  it.each(NEITHER)('совет и «почему» — ни то ни другое: %s', q => expect(kind(q)).toEqual({ count: false, lookup: false }));
  it.each([
    'Что я писала про бег этой осенью?',
    'Что я писала про отношения с мамой за этот год?',
    'Как менялось моё отношение к бегу за год?',
    // обзор с признаками счёта или справки — всё равно обзор
    'Как менялось, сколько раз в неделю я бегала за год?',
    'Когда и что я писала про бассейн?',
  ])('обзор и «как менялось» не получают строк: %s', q => expect(kind(q)).toEqual({ count: false, lookup: false }));
});

describe('метки типа в блоке хроники', () => {
  const n: ChronicleNote = { id: 'a1', at: new Date('2026-11-03T12:00:00').getTime(), title: 'Бассейн', chunks: ['Сходила в бассейн.'], vectors: [[1, 0, 0]] };
  const base = { mode: 'fact' as const, turnEmb: [1, 0, 0], notes: [n], corpus: { total: 10, from: '2026-01-01', to: '2026-12-01' }, withFocus: true };
  const head = (text: string, extra: { v2?: boolean; lookupRule?: boolean }) =>
    buildTopicChronicle({ ...base, text, ...extra })!.block.split('\n\n')[0];

  it('счёт — метка счёта в абзаце метки хода; справка — только с флагом', () => {
    const q = 'Сколько раз я ходила в бассейн в ноябре?';
    expect(head(q, { v2: true })).toBe(`${ARCHIVE_TURN_MARK}\n${ARCHIVE_COUNT_MARK}`);
    expect(head(q, { v2: true, lookupRule: true })).toBe(`${ARCHIVE_TURN_MARK}\n${ARCHIVE_COUNT_MARK}\n${ARCHIVE_LOOKUP_MARK}`);
  });

  it('справка без флага — без метки; с флагом — с меткой', () => {
    const q = 'В какой день недели я ходила к стоматологу?';
    expect(head(q, { v2: true })).toBe(ARCHIVE_TURN_MARK);
    expect(head(q, { v2: true, lookupRule: true })).toBe(`${ARCHIVE_TURN_MARK}\n${ARCHIVE_LOOKUP_MARK}`);
  });

  it('без v2 меток нет совсем', () => {
    const block = buildTopicChronicle({ ...base, text: 'Сколько раз я ходила в бассейн в ноябре?', lookupRule: true })!.block;
    expect(block).not.toContain(ARCHIVE_COUNT_MARK);
    expect(block).not.toContain(ARCHIVE_LOOKUP_MARK);
  });
});
