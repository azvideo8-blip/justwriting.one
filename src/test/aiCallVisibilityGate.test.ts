import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PRIVACY_POLICY } from '../features/navigation/pages/legalContent';

// HA-4 (дейлик 26.11, Н-1): вызов модели с текстом заметки без проверки видимости
// краснеет. TH-3 (`aiStoreVisibilityGate`) смотрит на чтения `ai*`-сторов, а ИИ-панель
// письма и «Analyze» в Диагностике брали текст из `versions` и буфера редактора — и
// отдавали его поставщику, даже если заметка скрыта от ИИ или в корзине.
//
// DA-5 (дейлик 27.11): проверка по файлу пропустила «Пакетный анализ» — примитив в файле
// был, но не перед вызовом. Теперь каждый файл с вызовом модели — строкой в CALLERS:
// методы и путь данных. Новый файл или метод — красный, пока не вписана причина;
// примитив без строки не пропуск. Поведение держат тесты мест (HA-1/HA-2, DA-1 и др.).
// Сюда же — прямой поток чата (`streamChat`, `callableChat`) и `callAi` с эндпоинтом модели в обход AIService.
// Мутации: вернуть цикл разбора в DiagnosticsPage.tsx → красный (файла нет в CALLERS);
// убрать noteHiddenFromAI из AIPanel.tsx при оставшемся isExcludedFromAI — ловит AIPanelHiddenNote.ha1.

const SRC = join(process.cwd(), 'src');
const toPosix = (p: string) => p.split(sep).join('/');

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Методы AIService, которые отправляют модели текст человека или его производные. `embed` — вектор, проверяется TH-3 у потребителей. */
const MODEL_CALL = /\bAIService\.(?:process|summarize|summarizeFacet|chat|streamChat|extractChatMemory|judgeFacets|pickInsight|matchInsight|rerank|pickAnchors)\b(?!\s*[:=])|\b(?:streamChat|callableChat)\s*\(|\bcallAi(?:<[^>]*>)?\(\s*['"](?:editWithAI|summarizeDocument|summarizeFacet|chatWithAI|extractChatMemory|judgeFacets|pickInsight|matchInsight|rerankNotes|pickAnchors|validateCustomPrompt)['"]/;

const PRIMITIVES = new RegExp(String.raw`\b(?:${[
  'noteHiddenFromAI',
  'isExcludedFromAI',
  'loadVisibleNoteKeys',
  'hiddenNoteIdsFromDocs',
  'dropInvisible',
  'dialogueFacetVisible',
  'usableMemories',
  'hideExcludedNotes',
  'citesHiddenNote',
  'coversOnlyLiveNotes',
].join('|')})\b`);

interface SourceFile { path: string; text: string }

/** Место вызова модели: какие методы файл зовёт и почему текст там уже проверен. */
interface Caller {
  /** Методы, как их видит MODEL_CALL: `AIService.chat`, `streamChat`, `callAi:editWithAI`. */
  methods: readonly string[];
  /** Путь данных: откуда текст и где перечитывается видимость перед вызовом. */
  reason: string;
  /** Файл без примитива видимости — только с этой отметкой (транспорт, выдержки граней). */
  noPrimitive?: true;
  /**
   * Пакет 0.11.37 (A36-4): какими пунктами §5 политики названы запросы файла к поставщику.
   * `owner` — политика их не называет, решение за владельцем (наблюдение, не красный).
   * Аудит 03.12-3 Н-3: метка сверяется с каждым вызовом — METHOD_POLICY и CALLTYPE_POLICY.
   */
  policy: readonly PolicyLabel[];
}

/**
 * Пункты §5 политики, которыми названы запросы к поставщику ИИ. Каждый — фраза из текста
 * (ru). Мутация: убрать фразу из legalContent.ts — красный «пункт политики пропал».
 */
const POLICY_CLAUSES = {
  analyze: /при нажатии кнопки разбора у конкретной записи/,
  chat_question: /при отправке вопроса в диалоге/,
  chat_service: /служебные запросы к тем же сведениям, обслуживающие разговор: название и краткий итог разговора, подсказка следующего вопроса, сохранение памяти собеседника, отбор и сверка выводов/,
  dictation: /по окончании диктовки на главном экране/,
} as const;
type PolicyClause = keyof typeof POLICY_CLAUSES;
type PolicyLabel = PolicyClause | 'owner';

/**
 * Аудит 03.12-3 Н-3: какой пункт может назвать каждый метод. Метка файла, которую не
 * разрешает ни один его вызов, — красный (мутация «useAIPageData: chat_service →
 * analyze» выживала, пока метка стояла на файл без сверки).
 */
const METHOD_POLICY: Readonly<Record<string, readonly PolicyLabel[]>> = {
  'AIService.summarize': ['analyze', 'owner'],
  'AIService.process': ['dictation', 'owner'],
  'AIService.chat': ['chat_question', 'chat_service', 'owner'],
  streamChat: ['chat_question'],
  callableChat: ['chat_question'],
  'AIService.extractChatMemory': ['chat_service'],
  'AIService.pickInsight': ['chat_service'],
  'AIService.matchInsight': ['chat_service'],
  'AIService.pickAnchors': ['chat_question'],
  'AIService.rerank': ['chat_question', 'owner'],
  'AIService.summarizeFacet': ['owner'],
  'AIService.judgeFacets': ['owner'],
  'callAi:validateCustomPrompt': ['owner'],
};

/** Служебные вызовы чата по `callType`: файл с таким вызовом обязан нести его пункт. */
const CALLTYPE_POLICY: Readonly<Record<string, readonly PolicyLabel[]>> = {
  auto_name: ['chat_service'],
  follow_up: ['chat_service'],
  system_task: ['chat_service', 'owner'],
};

/** Н-3: метки файла против его вызовов и служебных `callType`. Пусто — сходится. */
export function evaluatePolicyLabels(path: string, text: string, entry: Caller): string[] {
  const out: string[] = [];
  const clean = stripComments(text);
  const allowedBy = new Map<string, readonly PolicyLabel[]>();
  for (const m of entry.methods) {
    const allowed = METHOD_POLICY[m];
    if (!allowed) { out.push(`${path}: у метода ${m} нет строки METHOD_POLICY`); continue; }
    allowedBy.set(m, allowed);
    if (!allowed.some(l => entry.policy.includes(l))) out.push(`${path}: ${m} — метка ${entry.policy.join('/')} не из ${allowed.join('/')}`);
  }
  for (const [, ct] of clean.matchAll(/callType:\s*['"]([a-z_]+)['"]/g)) {
    const allowed = CALLTYPE_POLICY[ct!];
    if (!allowed) { out.push(`${path}: callType ${ct} без строки CALLTYPE_POLICY`); continue; }
    allowedBy.set(`callType:${ct}`, allowed);
    if (!allowed.some(l => entry.policy.includes(l))) out.push(`${path}: callType ${ct} — метка ${entry.policy.join('/')} не из ${allowed.join('/')}`);
  }
  for (const l of entry.policy) {
    if (![...allowedBy.values()].some(a => a.includes(l))) out.push(`${path}: метка ${l} не подходит ни одному вызову файла`);
  }
  return out;
}

const callName = (m: string) => m.replace(/\s*\($/, '').replace(/<[^>]*>/, '').replace(/\(\s*['"]/, ':').replace(/['"]$/, '');

// DA-5 (дейлик 27.11): примитив где-то в файле больше не пропуск. Каждый файл, который
// зовёт модель, — строкой в CALLERS с методами и путём данных. Новый файл или новый
// метод в старом — красный, пока не вписана причина. Так «Пакетный анализ» (DA-1) не
// прошёл бы: в DiagnosticsPage.tsx был isExcludedFromAI, но не перед вызовом.
export function evaluateCallGate(files: readonly SourceFile[], callers: Readonly<Record<string, Caller>>): string[] {
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const clean = stripComments(f.text);
    const found = [...new Set((clean.match(MODEL_CALL_ALL) ?? []).map(callName))];
    if (found.length === 0) continue;
    seen.add(f.path);
    const entry = callers[f.path];
    if (!entry) {
      findings.push(`${f.path}: вызов модели (${found.join(', ')}) вне CALLERS — впиши файл, методы и путь данных`);
      continue;
    }
    if (entry.reason.trim() === '') findings.push(`${f.path}: строка CALLERS без причины`);
    for (const m of found) if (!entry.methods.includes(m)) findings.push(`${f.path}: метод ${m} не вписан в CALLERS`);
    for (const m of entry.methods) if (!found.includes(m)) findings.push(`${f.path}: ${m} в CALLERS, но файл его не зовёт — убери`);
    if (!entry.noPrimitive && !PRIMITIVES.test(clean)) findings.push(`${f.path}: нет примитива видимости — проверка пропала?`);
  }
  for (const path of Object.keys(callers)) {
    if (!seen.has(path)) findings.push(`${path}: в CALLERS, но модель не зовёт — убери строку`);
  }
  return findings;
}

const MODEL_CALL_ALL = new RegExp(MODEL_CALL.source, 'g');

/** Все места вызова модели. Текст заметки по её номеру — только NoteAnalysisService. */
const CALLERS: Readonly<Record<string, Caller>> = {
  'src/features/ai/services/NoteAnalysisService.ts': { methods: ['AIService.summarize'], policy: ['analyze'],
    reason: 'единственный разбор заметки по номеру: строка перечитывается до вызова, перед записью свода и в транзакции' },
  'src/features/ai/hooks/useSyncDiagnostics.tsx': { methods: ['AIService.summarize'], policy: ['owner'],
    reason: 'облачная копия в Диагностике (HA-2): noteHiddenFromAI перед чтением версий и вызовом' },
  'src/features/ai/components/AIPanel.tsx': { methods: ['AIService.process'], policy: ['owner'],
    reason: 'буфер редактора (HA-1): noteHiddenFromAI прямо перед вызовом; нет id — несохранённый текст' },
  'src/features/ai/services/punctuateDictation.ts': { methods: ['AIService.process'], policy: ['dictation'],
    reason: 'кусок диктовки: isDictationNoteHidden → noteHiddenFromAI перед вызовом' },
  'src/features/ai/hooks/useAIChat.ts': { methods: ['AIService.chat', 'streamChat', 'callableChat'], policy: ['chat_question', 'chat_service'],
    reason: 'ход чата: контекст от aiChatContext (hideExcludedNotes), вложения — prepareAttachment с isExcludedFromAI, история — hiddenNoteIdsFromDocs' },
  'src/features/ai/utils/aiChatTransport.ts': { methods: ['streamChat', 'callableChat', 'AIService.chat'], policy: ['chat_question'], noPrimitive: true,
    reason: 'транспорт чата: текст ему передаёт useAIChat после сборки контекста' },
  'src/features/ai/hooks/useAIPageData.ts': { methods: ['AIService.chat'], policy: ['chat_service'],
    reason: 'подсказки после ответа: citesHiddenNote и legacyNoteHidden перед вызовом, сбой чтения — не шлём' },
  'src/features/ai/services/AIDialogueService.ts': { methods: ['AIService.chat'], policy: ['chat_service'],
    reason: 'итог диалога: hiddenNoteIdsFromDocs перед вызовом, ответ с цитатой скрытой уходит заглушкой' },
  'src/features/ai/hooks/useSaveInsight.ts': { methods: ['AIService.pickInsight'], policy: ['chat_service'],
    reason: 'кнопка «сохранить вывод»: реплики диалога, цитаты скрытых — hiddenNoteIdsFromDocs' },
  'src/features/ai/services/insightCapture.ts': { methods: ['AIService.pickInsight'], policy: ['chat_service'],
    reason: 'сбор вывода из диалога: тема-заметка проверяется isExcludedFromAI' },
  'src/features/ai/services/aiChatContext.ts': { methods: ['AIService.matchInsight', 'AIService.pickAnchors'], policy: ['chat_service', 'chat_question'],
    reason: 'сверка выводов в ходе: dialogueFacetVisible/hideExcludedNotes; pickAnchors передаётся ссылкой в buildHypothesisBlock (hypothesisTurn.ts), кандидаты там перечитываются перед вызовом' },
  'src/features/ai/services/AIChatMemoryService.ts': { methods: ['AIService.extractChatMemory'], policy: ['chat_service'],
    reason: 'память из диалога: тема-заметка isExcludedFromAI, память — usableMemories' },
  'src/features/ai/services/AIProfileService.ts': { methods: ['AIService.chat'], policy: ['owner'],
    reason: 'портрет: своды только видимых заметок (loadVisibleNoteKeys), память — usableMemories' },
  'src/features/ai/services/AIProfileFacetSummarizer.ts': { methods: ['AIService.summarizeFacet'], policy: ['owner'],
    reason: 'описание грани: выдержки только видимых заметок (loadVisibleNoteKeys)' },
  'src/features/ai/services/AIMonthlyDigestService.ts': { methods: ['AIService.summarizeFacet'], policy: ['owner'],
    reason: 'дайджест месяца: coversOnlyLiveNotes перед вызовом' },
  'src/features/ai/services/AIFacetJudgeService.ts': { methods: ['AIService.judgeFacets', 'AIService.summarizeFacet'], policy: ['owner'], noPrimitive: true,
    reason: 'судья граней: выдержки граней, список уже отфильтрован AIProfileFacetService.getAll (TH-3)' },
  'src/features/ai/utils/retrieval/searchNotes.ts': { methods: ['AIService.rerank'], policy: ['chat_question', 'owner'],
    reason: 'переранжирование: кандидаты только видимые (loadVisibleNoteKeys/hiddenNoteIdsFromDocs)' },
  'src/features/ai/services/AIPersonaService.ts': { methods: ['callAi:validateCustomPrompt'], policy: ['owner'], noPrimitive: true,
    reason: 'проверка своей персоны (аудит 03.12-3 Н-3): текст, который человек сам вписал, не заметки' },
  'src/features/ai/utils/retrieval/searchNotesMulti.ts': { methods: ['AIService.rerank'], policy: ['chat_question'],
    reason: 'переранжирование нескольких запросов: те же фильтры, что searchNotes' },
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
    .filter(f => !f.path.startsWith('src/test/') && !f.path.startsWith('src/testing/') && f.path !== 'src/features/ai/services/AIService.ts');
// AIService.ts — сами обёртки над callAi: проверка у тех, кто их зовёт.
}

/**
 * EC-5 (исследование 03.12, вариант 2): текст уходит поставщику и на векторы — `AIService.embed`.
 * Каждый файл с ним — строкой здесь: чей текст и где проверена видимость. Новый — красный.
 */
const EMBEDDERS: Readonly<Record<string, { reason: string; policy: PolicyLabel | 'app_text' }>> = {
  'src/features/ai/utils/embeddingIndexer.ts': { policy: 'owner', reason: 'текст заметки: isExcludedFromAI и «разобрана» до вызова, перечитка перед вызовом и перед записью' },
  'src/features/ai/services/AICommitmentService.ts': { policy: 'owner', reason: 'обещания заметки: stillVisible в цикле перед вызовом' },
  'src/features/ai/services/aiChatContext.ts': { policy: 'chat_question', reason: 'запрос человека; тема разговора — после проверки видимости заметки-темы' },
  'src/features/ai/services/chatContext/embeddings.ts': { policy: 'chat_question', reason: 'реплика человека в ходе чата' },
  'src/features/ai/services/AIChatMemoryService.ts': { policy: 'chat_service', reason: 'текст памяти: память только из usableMemories' },
  'src/features/ai/services/AIDialogueService.ts': { policy: 'chat_service', reason: 'итог диалога — после проверки скрытых цитат и темы' },
  'src/features/ai/services/AIProfileFacetBuilder.ts': { policy: 'app_text', reason: 'сиды доменов (текст приложения, не человека)' },
  'src/features/ai/utils/domainSeeds.ts': { policy: 'app_text', reason: 'сиды доменов (текст приложения, не человека)' },
  'src/features/ai/utils/relatedNotes.ts': { policy: 'owner', reason: 'seed.text — оба входа передают docId (векторы с устройства, без вызова); выдача фильтруется isExcludedFromAI' },
  'src/features/ai/utils/retrieval/searchNotes.ts': { policy: 'chat_question', reason: 'запрос человека' },
  'src/features/ai/utils/retrieval/searchNotesMulti.ts': { policy: 'chat_question', reason: 'запросы человека' },
};

/** EC-5: импорт точки выхода к модели не ради вызова модели — служебные эндпоинты и типы. */
const SERVICE_IMPORTS: Readonly<Record<string, string>> = {
  'src/features/ai/hooks/useDiagnosticsData.ts': 'callAi: getAIUsageStats, resetUserLimit — счётчики, без текста',
  'src/features/ai/services/AIProfileFacetService.ts': 'тип/константы AIService, вызова нет',
  'src/features/ai/services/chatContext/types.ts': 'типы',
  'src/features/ai/store/useAiLimitStore.ts': 'типы/лимиты, вызова нет',
  'src/features/ai/utils/aiAuthorship.ts': 'типы, вызова нет',
  'src/features/auth/services/AuthService.ts': 'callAi: deleteAccount — без текста',
};

const EXIT_IMPORT = /from\s+'[^']*\/(?:AIService|core\/ai\/callAi)'|import\(\s*'[^']*\/(?:AIService|core\/ai\/callAi)'\s*\)|\{[^}]*\b(?:streamChat|callableChat)\b[^}]*\}\s*from\s+'[^']*aiChatTransport'/;

describe('HA-4/DA-5: каждый вызов модели — в CALLERS с путём данных', () => {
  const files = loadSources();

  it('гейт не слепой: вызовов модели в репозитории больше десяти файлов', () => {
    expect(files.filter(f => MODEL_CALL.test(stripComments(f.text))).length).toBeGreaterThan(10);
  });

  it('в репозитории нет вызовов модели вне CALLERS, лишних методов и протухших строк', () => {
    expect(evaluateCallGate(files, CALLERS)).toEqual([]);
  });

  it('самопроверка: примитив в файле без строки CALLERS — всё равно находка (случай DA-1)', () => {
    const da1 = 'const pending = docs.filter(d => !isExcludedFromAI(d));\nfor (const d of pending) await AIService.summarize({ content });';
    expect(evaluateCallGate([{ path: 'src/x.ts', text: da1 }], {})).toHaveLength(1);
  });

  it('самопроверка: новый метод в вписанном файле, протухший метод, пропавший примитив, пустая причина', () => {
    const entry = { methods: ['AIService.chat'], reason: 'причина', policy: ['chat_question'] as const };
    const ok = 'if (await noteHiddenFromAI(id)) return; await AIService.chat({});';
    expect(evaluateCallGate([{ path: 'src/x.ts', text: ok }], { 'src/x.ts': entry })).toEqual([]);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: ok + ' await AIService.summarize({});' }], { 'src/x.ts': entry })).toEqual(['src/x.ts: метод AIService.summarize не вписан в CALLERS']);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: 'await noteHiddenFromAI(id);' }], { 'src/x.ts': entry })).toEqual(['src/x.ts: в CALLERS, но модель не зовёт — убери строку']);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: 'await AIService.chat({});' }], { 'src/x.ts': entry })).toEqual(['src/x.ts: нет примитива видимости — проверка пропала?']);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: ok }], { 'src/x.ts': { ...entry, reason: ' ' } })).toEqual(['src/x.ts: строка CALLERS без причины']);
  });

  it('самопроверка: прямой callAi с эндпоинтом модели и поток чата видны; служебный callAi — нет; комментарий не считается', () => {
    expect(evaluateCallGate([{ path: 'src/x.ts', text: "await callAi('editWithAI', { content });" }], {})).toHaveLength(1);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: 'await streamChat({ messages });' }], {})).toHaveLength(1);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: "await callAi('getAIUsageStats', {});" }], {})).toEqual([]);
    expect(evaluateCallGate([{ path: 'src/x.ts', text: '// AIService.process(text)\nconst a = 1;' }], {})).toEqual([]);
  });

  // EC-5: ссылка на метод, алиас, деструктуризация, `AIService['x']` — всё начинается с
  // импорта. Импортировал точку выхода к модели — впиши файл: вызов (CALLERS), вектор
  // (EMBEDDERS) или служебный импорт с причиной. Мутация: убрать строку из SERVICE_IMPORTS — красный.
  it('каждый, кто импортирует точку выхода к модели, — в одном из списков', () => {
    const listed = new Set([...Object.keys(CALLERS), ...Object.keys(EMBEDDERS), ...Object.keys(SERVICE_IMPORTS)]);
    const importers = files.filter(f => EXIT_IMPORT.test(stripComments(f.text))).map(f => f.path);
    expect(importers.length).toBeGreaterThan(20);
    expect(importers.filter(p => !listed.has(p)), 'импорт точки выхода к модели вне списков').toEqual([]);
    expect(Object.keys(SERVICE_IMPORTS).filter(p => !importers.includes(p)), 'протухшая строка SERVICE_IMPORTS').toEqual([]);
  });

  it('векторы: каждый AIService.embed — в EMBEDDERS, протухших строк нет', () => {
    const embedders = files.filter(f => /\bAIService\.embed\b/.test(stripComments(f.text))).map(f => f.path).sort();
    expect(embedders).toEqual(Object.keys(EMBEDDERS).sort());
  });

  // Пакет 0.11.37 (A36-4) + аудит 03.12-3 Н-3: пункт политики — у каждого вызова.
  // Мутации: убрать «подсказка следующего вопроса» из legalContent.ts — красный «пункт
  // пропал»; useAIPageData `chat_service` → `analyze` — красный «метка не из»;
  // useAIChat без `chat_service` — красный по callType auto_name.
  it('каждый вызов модели назван пунктом политики, пункты есть в её тексте', () => {
    const ru = PRIVACY_POLICY.ru.sections.flatMap(s => s.paragraphs).join('\n');
    const missing = Object.entries(POLICY_CLAUSES).filter(([, re]) => !re.test(ru)).map(([k]) => k);
    expect(missing, 'пункт политики пропал из текста').toEqual([]);
    const byPath = new Map(files.map(f => [f.path, f.text]));
    const problems = Object.entries(CALLERS).flatMap(([p, c]) => evaluatePolicyLabels(p, byPath.get(p) ?? '', c));
    expect(problems).toEqual([]);
    const used = new Set([...Object.values(CALLERS).flatMap(c => c.policy), ...Object.values(EMBEDDERS).map(e => e.policy)]);
    expect(Object.keys(POLICY_CLAUSES).filter(k => !used.has(k as PolicyClause)), 'пункт без вызова — убери').toEqual([]);
    // Наблюдение (правило новых ворот): что политика не называет — в журнал, решение за владельцем.
    const pending = [
      ...Object.entries(CALLERS).filter(([, c]) => c.policy.includes('owner')).map(([p]) => p),
      ...Object.entries(EMBEDDERS).filter(([, e]) => e.policy === 'owner').map(([p]) => `${p} (векторы)`),
    ];
    if (pending.length > 0) console.warn(`[policy-gate] политика не называет (ждёт владельца): ${pending.join(', ')}`);
  });

  it('самопроверка: неверная метка и пропущенный служебный callType — находки', () => {
    const chat = { methods: ['AIService.chat'], reason: 'r', policy: ['analyze'] as const };
    expect(evaluatePolicyLabels('x.ts', 'await AIService.chat({});', chat)).toHaveLength(2);
    const named = { methods: ['AIService.chat'], reason: 'r', policy: ['chat_question'] as const };
    expect(evaluatePolicyLabels('x.ts', "await AIService.chat({ callType: 'auto_name' });", named)).toHaveLength(1);
    expect(evaluatePolicyLabels('x.ts', 'await AIService.chat({});', named)).toEqual([]);
  });
});
