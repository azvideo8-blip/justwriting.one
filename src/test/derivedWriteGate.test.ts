import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { relative, sep } from 'node:path';

/**
 * Аудит 16.12, третий круг «стёртое возвращается» (0.11.54 → 0.11.55 → 0.11.56):
 * каждый круг находил писателя ИИ-стора, который писал строку, начатую до
 * «Удалить все данные ИИ» или уборки заметки, — после неё. Производное пишется
 * только через `putDerived`/`updateDerived` (src/core/ai/derivedWrite.ts): страж и
 * запись одной транзакцией, номер заметки — местный и uuid.
 *
 * Храповик: прямые записи в ИИ-сторы ниже — каждая с причиной, почему стёртое
 * она вернуть не может. Новая прямая запись — красный; убрали — опустите число. Где именно —
 * `GATE_SITES=1 npx vitest run src/test/derivedWriteGate.test.ts`.
 *
 * Аудит 0.11.60 (Н-3 Qoder): ворота на регулярках обходились в третий раз подряд
 * (`const os = tx.objectStore('ai…'); os.put`, `tx.store.put`, курсор). Теперь — по
 * типам TypeScript: запись — вызов `put`/`add`/`update` на объекте idb (база,
 * хранилище, курсор) или на сыром IndexedDB/`any`; стор берётся из параметра типа,
 * так что псевдонимы, `tx.store` и курсоры видны одинаково. Стор неизвестен
 * (переменная, `never`, сырой IndexedDB) — запись считается.
 */
const ALLOWED: Record<string, { n: number; why: string }> = {
  'src/features/ai/services/AIDialogueService.ts': { n: 17, why: 'разговор — правка человека в эту минуту, строки перечитываются в той же транзакции; снятие разговора из граней — чтение и запись одной транзакцией' },
  'src/core/services/LocalDocumentService.ts': { n: 3, why: 'надгробие разговора при удалении заметки; номер заметки в разборе и векторе — перечитка в транзакции' },
  'src/core/services/LocalStoreSyncService.ts': { n: 4, why: 'служебные поля синка: строка перечитывается в транзакции, пропавшую не воскрешают (2 разговора + 2 по имени стора)' },
  'src/features/ai/services/AIRestoreService.ts': { n: 2, why: 'разговоры: страж внутри транзакции записи; грани — страж по их заметкам внутри замка граней' },
  'src/features/ai/services/AIChatMemoryService.ts': { n: 1, why: 'курсор извлечения в разговоре — перечитка в транзакции' },
  'src/features/ai/services/AIEmbeddingService.ts': { n: 2, why: 'save: страж и видимость в транзакции записи; resolveCanonicalId — перечитка в транзакции' },
  'src/features/ai/services/AICommitmentService.ts': { n: 1, why: 'статус плана — перечитка строки в транзакции, пишется только открытая' },
  'src/features/ai/services/AISummaryService.ts': { n: 2, why: 'save: страж (оба номера заметки) и видимость в транзакции записи (разбор + хроника)' },
  'src/features/ai/services/AITimelineService.ts': { n: 1, why: 'хроника пересобирается из разборов, прочитанных в той же транзакции' },
  'src/features/ai/services/AIPersonaService.ts': { n: 2, why: 'персона — правка человека, не производное заметок' },
  'src/features/ai/services/AIProfileService.ts': { n: 1, why: 'портрет — своя эпоха (core/ai/portraitEpoch)' },
  'src/features/ai/services/AIProfileFacetBuilder.ts': { n: 2, why: 'векторы семян таксономии — не из заметок; грани сборки — после фильтра стражем сборки, в замке' },
  'src/core/services/facetLock.ts': { n: 2, why: 'запись граней под замком; putFacetFresh — свежая строка и страж в одной транзакции' },
  'src/core/services/noteDerivativePurge.ts': { n: 1, why: 'уборка заметки из граней — чтение и запись одной транзакцией' },
  'src/features/settings/services/migrationImport.ts': { n: 1, why: 'импорт своего файла по действию человека — не строка из снимка до стирания' },
  'src/core/storage/localDb.ts': { n: 6, why: 'обёртка db.put (перенос отметки облака, перечитка в транзакции), снятие поля при обновлении схемы, перенос старой базы при входе' },
  'src/core/crypto/keyVaultCache.ts': { n: 1, why: 'кэш ключа сейфа, не ИИ (сырой IndexedDB)' },
};

const AI_STORE = /^(?:ai\w+|lifeStory)$/;
const WRITES = new Set(['put', 'add', 'update']);
const IDBP_STORE = new Set(['IDBPObjectStore', 'IDBPCursor', 'IDBPCursorWithValue']);
const RAW = new Set(['IDBObjectStore', 'IDBCursor', 'IDBCursorWithValue']);

/** Имена сторов из типа; `null` — по типу не понять (переменная, `never`, generic). */
function storeNames(t: ts.Type): string[] | null {
  const parts = t.isUnion() ? t.types : [t];
  const out: string[] = [];
  for (const p of parts) {
    if (!p.isStringLiteral()) return null;
    out.push(p.value);
  }
  return out.length > 0 ? out : null;
}

/** Число прямых записей в ИИ-сторы (или в неизвестный стор) по файлам. */
function countWrites(program: ts.Program, files: readonly string[]): Record<string, number> {
  const checker = program.getTypeChecker();
  const found: Record<string, number> = {};
  const wanted = new Set(files);
  for (const sf of program.getSourceFiles()) {
    if (!wanted.has(sf.fileName)) continue;
    const rel = relative(process.cwd(), sf.fileName).split(sep).join('/');
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && WRITES.has(n.expression.name.text)) {
        const method = n.expression.name.text;
        const recv = checker.getTypeAtLocation(n.expression.expression);
        const name = recv.getSymbol()?.getName() ?? '';
        const decl = checker.getResolvedSignature(n)?.getDeclaration();
        const from = decl?.getSourceFile().fileName ?? '';
        let stores: string[] | null | undefined; // undefined — не запись в IndexedDB
        if (!decl) stores = null; // `any` и прочие вызовы без объявления
        else if (/\/node_modules\/idb\//.test(from)) {
          if (name === 'IDBPDatabase' && method !== 'update') {
            const arg = n.arguments[0];
            stores = arg ? storeNames(checker.getTypeAtLocation(arg)) : null;
          } else if (IDBP_STORE.has(name)) {
            const arg = checker.getTypeArguments(recv as ts.TypeReference)[2];
            stores = arg ? storeNames(arg) : null;
          } else stores = null;
        } else if (/\/typescript\/lib\/lib\.[\w.]+\.d\.ts$/.test(from)) {
          // Сырой IndexedDB — стор по типу не узнать; Set.add и прочее из lib — не запись.
          const owner = ts.isInterfaceDeclaration(decl.parent) ? decl.parent.name.text : '';
          if (RAW.has(owner)) stores = null;
        } else if (!/\/node_modules\//.test(from) && (ts.isMethodSignature(decl) || ts.isPropertySignature(decl) || ts.isFunctionTypeNode(decl))) {
          // Метод объявлен в проекте без тела: свой интерфейс или приведение
          // (`as { put(v) }`) поверх хранилища — что за ним, по типу не доказать. Метод с
          // телом (сервис) не считается: записи в его теле видны и так.
          stores = null;
        }
        if (stores !== undefined && (stores === null || stores.some(s => AI_STORE.test(s)))) {
          found[rel] = (found[rel] ?? 0) + 1;
          if (process.env.GATE_SITES) console.warn('SITE', rel + ':' + (sf.getLineAndCharacterOfPosition(n.getStart()).line + 1), name || 'any', stores?.join('|') ?? '?', from.split('/').slice(-2).join('/'));
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return found;
}

function loadConfig(): ts.ParsedCommandLine {
  return ts.getParsedCommandLineOfConfigFile('tsconfig.json', {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: d => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); },
  })!;
}

const isProd = (f: string) => /\/src\//.test(f) && !/\.test\.tsx?$/.test(f) && !/\/(?:__tests__|test|testing)\//.test(f);

describe('a56: производное ИИ пишется только через putDerived', () => {
  it('прямых записей в ИИ-сторы не больше перечисленных', () => {
    const cfg = loadConfig();
    const files = cfg.fileNames.filter(f => isProd(f) && !f.endsWith('/src/core/ai/derivedWrite.ts'));
    const found = countWrites(ts.createProgram(files, cfg.options), files);
    const expected = Object.fromEntries(Object.entries(ALLOWED).map(([f, { n }]) => [f, n]));
    expect(found).toEqual(expected);
  }, 120_000);

  it('видит обходы регулярных ворот (Н-3 0.11.59 и 0.11.60)', () => {
    const cfg = loadConfig();
    const probe = `${process.cwd()}/src/__derivedWriteGateProbe__.ts`.split(sep).join('/');
    const code = [
      "import { getLocalDb } from './core/storage/localDb';",
      'export async function probe(row: never) {',
      '  const db = await getLocalDb();',
      // 1. стор в переменной внутри массива транзакции
      "  const store = 'aiThemeLedger' as const;",
      "  const tx = db.transaction([store, 'documents'], 'readwrite');",
      '  await tx.objectStore(store).put(row);',
      // 2. хранилище в переменной
      "  const os = tx.objectStore('aiThemeLedger');",
      '  await os.put(row);',
      // 3. tx.store
      "  const t2 = db.transaction('aiTimeline', 'readwrite');",
      '  await t2.store.put(row);',
      // 4. курсор
      '  const c = await t2.store.openCursor();',
      '  if (c) await c.update(row);',
      // 5. стор, спрятанный за never
      '  await db.put(store as never, row);',
      // 6. `any`
      "  await (db as any).put('aiBeliefs', row);",
      // контроль: не ИИ-стор и не IndexedDB — не считается
      "  await db.put('documents', row);",
      '  new Set<number>().add(1);',
      '}',
    ].join('\n');
    const host = ts.createCompilerHost(cfg.options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (f, lang, ...rest) => (f === probe ? ts.createSourceFile(f, code, lang) : getSourceFile(f, lang, ...rest));
    const fileExists = host.fileExists.bind(host);
    host.fileExists = f => f === probe || fileExists(f);
    const found = countWrites(ts.createProgram([probe], cfg.options, host), [probe]);
    expect(Object.values(found)).toEqual([6]);
  }, 60_000);
});
