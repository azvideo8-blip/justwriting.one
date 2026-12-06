import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Ворота «день письма из одного источника» (дейлик 05.12, правило 3; владелец 05.12).
// Серия, дни, слова по дням и час активности считаются только через `getSessionDates`,
// `getActiveDayKeys`, `getSittingTimes`, `wordsByDay` (src/core/utils/utils.ts, writingDays.ts). Дейлик
// нашёл семь входов, которые брали один день заметки (последнюю правку) или крутили свой
// цикл по подходам: главный экран, «Завершить», календарь архива, «В этот день» на
// главном, ритм часов — и каждый расходился с профилем.
// Каждый файл, который читает ОДНУ дату заметки (`getSessionDate`,
// `new Date(x.sessionStartTime)`) или сам перебирает подходы, — строкой в READERS с
// причиной, почему здесь нужна одна дата (подпись, место строки в списке). Новый файл —
// красный, пока причина не вписана; протухшая строка — красная. Поведение держат тесты
// входов (daySource.d05, lifeLogTodayUnknown.d05, MobileMeScreenMc7).
// Мутация: вернуть в HourRhythm `new Date(s.sessionStartTime)` — красный.

const SRC = join(process.cwd(), 'src');
const toPosix = (p: string) => p.split(sep).join('/');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

// Аудит 06.12 Н-4: прежнее выражение не видело `??`/`?.`, `parseCloudDate(x.createdAt)` и
// синтетических подходов из first/lastSessionAt (бывшая форма «В этот день» на главном).
// `lastSessionAt` как таковой здесь не ловится: это законная дата заметки в синке,
// экспорте, ИИ и подписях (30 файлов). «День письма по lastSessionAt» держат ворота
// поведения `daySourceAgreement.d06` — все экраны сходятся на одном архиве.
const SINGLE_DATE = new RegExp([
  String.raw`\bgetSessionDate\(`,
  String.raw`(?:new Date|toDate|parseCloudDate)\(\s*\w+\??\.sessionStartTime\b`,
  String.raw`parseCloudDate\(\s*\w+\??\.createdAt\b`,
  String.raw`\.savedAt\s*(?:\|\||\?\?)\s*\w+\??\.sessionStartedAt\b`,
  String.raw`savedAt:\s*\w+\??\.(?:first|last)SessionAt\b`,
].join('|'));

interface SourceFile { path: string; text: string }

export function evaluateDaySourceGate(files: readonly SourceFile[], readers: Readonly<Record<string, string>>): string[] {
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (!SINGLE_DATE.test(stripComments(f.text))) continue;
    seen.add(f.path);
    const reason = readers[f.path];
    if (reason === undefined) findings.push(`${f.path}: одна дата заметки вне READERS — дни/час бери из getSessionDates/getActiveDayKeys/getSittingTimes/wordsByDay или впиши файл с причиной`);
    else if (reason.trim() === '') findings.push(`${f.path}: строка READERS без причины`);
  }
  for (const path of Object.keys(readers)) {
    if (!seen.has(path)) findings.push(`${path}: в READERS, но одну дату не читает — убери строку`);
  }
  return findings;
}

/** Места, где одна дата заметки — по делу. Серии, дней и часа здесь нет. */
const READERS: Readonly<Record<string, string>> = {
  'src/core/utils/utils.ts':
    'сам источник: getSessionDate/getSessionDates',
  'src/core/utils/writingDays.ts':
    'сам источник: getSittingTimes/wordsByDay (вне стартового чанка)',
  'src/core/components/OnThisDayCard.tsx':
    'подпись карточки, когда совпавшего дня нет; поиск совпадения — по getSessionDates',
  'src/features/writing/hooks/useWritingActions.ts':
    'начало текущего письма (стор сессии), не дата заметки',
  'src/features/writing/utils/lifeLogUtils.ts':
    'место строки журнала (одна заметка — одна строка под днём последней правки); серия, кружки и 7 дней — через getSessionDates/getActiveDayKeys/wordsByDay',
  'src/features/archive/hooks/useArchiveGrouping.ts':
    'место строки списка архива (день последней правки или выбранный день); календарь — через getSessionDates',
  'src/features/archive/components/NoteRow.tsx':
    'подпись даты и времени заметки в строке',
  'src/features/archive/components/GridNoteCard.tsx':
    'подпись даты заметки в карточке сетки',
  'src/features/writing/components/LifeLogPanel.tsx':
    'подпись времени строки журнала; «Сегодня», столбики и серия — через computeDailySummary/wordsByDay',
  'src/features/writing/hooks/useOnThisDayHome.ts':
    'сбой чтения подходов — первая и последняя даты заметки (карточка — подсказка, не счёт дней)',
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      out.push(...walk(p));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

function loadSources(): SourceFile[] {
  return walk(SRC)
    .map(p => ({ path: toPosix(relative(process.cwd(), p)), text: readFileSync(p, 'utf8') }))
    .filter(f => !f.path.startsWith('src/test/') && !f.path.startsWith('src/testing/'));
}

describe('ворота «день письма из одного источника»: одна дата заметки — только в READERS с причиной', () => {
  const files = loadSources();

  it('гейт не слепой: мест с одной датой больше трёх', () => {
    expect(files.filter(f => SINGLE_DATE.test(stripComments(f.text))).length).toBeGreaterThan(3);
  });

  it('в репозитории нет чтений одной даты вне READERS и протухших строк', () => {
    expect(evaluateDaySourceGate(files, READERS)).toEqual([]);
  });

  it('ловит прежние формы: час по последней правке, свой цикл по подходам, getSessionDate', () => {
    const forms = [
      'const d = s.sessionStartTime ? new Date(s.sessionStartTime) : toDate(s.createdAt);',
      'const ts = sitting.savedAt || sitting.sessionStartedAt;',
      'const d = getSessionDate(s);',
      'const t = toDate(session.sessionStartTime);',
      'const ts = sitting.savedAt ?? sitting.sessionStartedAt;',
      'const d = new Date(s?.sessionStartTime);',
      'const fake = [{ savedAt: d.firstSessionAt }, { savedAt: d.lastSessionAt }];',
      'const d = parseCloudDate(s.createdAt);',
    ];
    for (const text of forms) {
      expect(evaluateDaySourceGate([{ path: 'src/features/x/New.tsx', text }], {}), text).toHaveLength(1);
    }
    expect(evaluateDaySourceGate([{ path: 'src/features/x/New.tsx', text: '// getSessionDate(s) в комментарии' }], {})).toEqual([]);
  });
});
