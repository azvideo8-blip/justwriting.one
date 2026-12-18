import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * Аудит 16.12, третий круг «стёртое возвращается» (0.11.54 → 0.11.55 → 0.11.56):
 * каждый круг находил писателя ИИ-стора, который писал строку, начатую до
 * «Удалить все данные ИИ» или уборки заметки, — после неё. Производное пишется
 * только через `putDerived` (src/core/ai/derivedWrite.ts): страж и запись одной
 * транзакцией, номер заметки — местный и uuid.
 *
 * Храповик: прямые записи в ИИ-сторы ниже — каждая с причиной, почему стёртое
 * она вернуть не может. Новая прямая запись — красный; убрали — опустите число.
 */
const ALLOWED: Record<string, { n: number; why: string }> = {
  // Литеральные ИИ-сторы.
  'src/features/ai/services/AIDialogueService.ts': { n: 20, why: 'разговор — правка человека в эту минуту; строки перечитываются в той же транзакции' },
  'src/core/services/LocalDocumentService.ts': { n: 4, why: 'надгробие разговора при удалении заметки; номер заметки в разборе и векторе — перечитка в транзакции (транзакция + 2 записи)' },
  'src/core/services/LocalStoreSyncService.ts': { n: 4, why: 'служебные поля синка: строка перечитывается в транзакции, пропавшую не воскрешают (2 разговора + 2 по имени стора)' },
  'src/features/ai/services/AIRestoreService.ts': { n: 2, why: 'разговоры: снятие стёртых в облаке; слияние — страж внутри транзакции записи' },
  'src/features/ai/services/AIChatMemoryService.ts': { n: 2, why: 'курсор извлечения в разговоре (перечитка в транзакции) и удаление памяти разговора' },
  'src/features/ai/services/AIEmbeddingService.ts': { n: 3, why: 'save: страж и видимость в транзакции записи; resolveCanonicalId — перечитка в транзакции' },
  'src/features/ai/services/AICommitmentService.ts': { n: 1, why: 'статус плана — перечитка строки в транзакции, пишется только открытая' },
  'src/features/ai/services/AISummaryService.ts': { n: 3, why: 'save: страж (оба номера заметки) и видимость в транзакции записи (транзакция + разбор + хроника)' },
  'src/features/ai/services/AITimelineService.ts': { n: 1, why: 'хроника пересобирается из разборов, прочитанных в той же транзакции' },
  'src/features/ai/services/AIPersonaService.ts': { n: 2, why: 'персона — правка человека, не производное заметок' },
  'src/features/ai/services/AIProfileService.ts': { n: 1, why: 'портрет — своя эпоха (core/ai/portraitEpoch)' },
  'src/features/ai/services/AIProfileFacetBuilder.ts': { n: 1, why: 'векторы семян таксономии — не из заметок' },
  'src/core/services/facetLock.ts': { n: 1, why: 'единственная запись граней (замок); грани — эпоха портрета' },
  'src/features/settings/services/migrationImport.ts': { n: 2, why: 'импорт своего файла по действию человека — не строка из снимка до стирания (транзакция + запись)' },
  // Имя стора в переменной.
  'src/core/storage/localDb.ts': { n: 4, why: 'обёртка db.put, полная очистка, перенос старой базы при входе' },
  'src/core/crypto/keyVaultCache.ts': { n: 3, why: 'кэш ключа сейфа, не ИИ (транзакция + objectStore(store).put)' },
};

// Любые кавычки: мутация с "aiX" проходила мимо ворот (16.12).
const Q = `['"\`]`;
// Аудит 17.12: lifeStory чистится «Удалить все данные ИИ» вместе с ai* — тоже ИИ-стор.
const AI = `(?:ai\\w+|lifeStory)`;
// Аудит 0.11.58 (Н-G): запись `tx.objectStore('ai…').put` внутри уже учтённой транзакции
// не считалась — новая такая запись проходила мимо ворот. Теперь каждая — по месту.
const LITERAL = new RegExp(`\\.(?:put|add)\\(\\s*${Q}${AI}${Q}|objectStore\\(\\s*${Q}${AI}${Q}\\s*\\)\\.(?:put|add)\\(|transaction\\(\\s*(?:\\[[^\\]]*${Q}${AI}${Q}[^\\]]*\\]|${Q}${AI}${Q})\\s*,\\s*${Q}readwrite${Q}`, 'g');
// Аудит 0.11.59 (Н-3 Qoder): имя стора в переменной — и внутри массива транзакции
// (`transaction([store, 'documents'], 'readwrite')`), и в `objectStore(store).put(`.
const ID = `[a-zA-Z_][\\w.!]*`;
const DYNAMIC = new RegExp(`transaction\\(\\s*(?:${ID}|\\[\\s*(?:[^\\]]*,\\s*)?${ID}\\s*(?:,[^\\]]*)?\\])\\s*(?:as [^,]+)?,\\s*${Q}readwrite${Q}|objectStore\\(\\s*${ID}\\s*(?:as [^)]+)?\\)\\.(?:put|add)\\(`, 'g');
const count = (text: string) => (text.match(LITERAL)?.length ?? 0) + (text.match(DYNAMIC)?.length ?? 0);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'test' && name !== 'testing') walk(p, out); }
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p.split(sep).join('/'));
  }
  return out;
}

describe('a56: производное ИИ пишется только через putDerived', () => {
  it('прямых записей в ИИ-сторы не больше перечисленных', () => {
    const found: Record<string, number> = {};
    for (const f of walk('src')) {
      if (f === 'src/core/ai/derivedWrite.ts') continue;
      const text = readFileSync(f, 'utf8');
      const n = count(text);
      if (n > 0) found[f] = n;
    }
    const expected = Object.fromEntries(Object.entries(ALLOWED).map(([f, { n }]) => [f, n]));
    expect(found).toEqual(expected);
  });

  it('видит запись с именем стора в переменной (обход Н-3, аудит 0.11.59)', () => {
    const bypass = [
      "const store = 'aiThemeLedger' as const;",
      "const tx = db.transaction([store, 'documents'] as never, 'readwrite');",
      'await tx.objectStore(store as never).put({ ...t, evidence } as never);',
    ].join('\n');
    expect(count(bypass)).toBe(2);
  });
});
