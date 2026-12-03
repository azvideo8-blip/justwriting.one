import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Ворота «разрушающее удаление» (владелец 29.11, после дейлика 29.11 Н-1): правило
// «перечитай строку перед удалением навсегда» стояло в «Очистить корзину» и
// авточистке, а одиночное «Удалить навсегда» шло мимо. Каждый файл, который зовёт
// стирающий примитив, — строкой в DELETERS с причиной: почему здесь можно и где
// перечитывается состояние. Новый файл — красный, пока причина не вписана; протухшая
// строка — красная. Как и ворота вызовов модели (aiCallVisibilityGate), это проверка
// по файлу: поведение держат тесты мест (archiveTrash, lostSessionWipeOffer и др.).
// Мутация: позвать StorageService.deleteDocument из нового файла — красный.

const SRC = join(process.cwd(), 'src');
const toPosix = (p: string) => p.split(sep).join('/');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Примитивы, после которых заметки (или всей базы аккаунта) больше нет. */
// Ревью 0.11.30: и форма через хранилище транзакции — objectStore('documents').delete(…), docStore.delete(…).
const DELETE_CALL = /\b(?:StorageService|LocalDocumentService|LocalStorageService|DocumentService|DataProvider)\.deleteDocument\s*\(|\.delete\(\s*['"]documents['"]|objectStore\(\s*['"]documents['"]\s*\)\.delete\s*\(|\bdocStore\.delete\s*\(|\bdeleteLocalDatabase\s*\(|\bwipeDeviceDataForUid\s*\(/;
// Дейлик 30.11 (Н-5): и версии, черновики, «стереть всё» провайдеров, журнал облачных
// удалений хранилищ ИИ; и сервер — SQL-удаление строк с данными человека в api/.
const DELETE_MORE = /\.delete\(\s*['"](?:versions|drafts)['"]|objectStore\(\s*['"](?:versions|drafts)['"]\s*\)\.delete\s*\(|\bverStore\.delete\s*\(|\bdeleteAll[A-Z]\w*\s*\(|\bdeleteLocalStoreRecords?\w*\s*\(|\bdeleteVersionsBatch\s*\(|\bdeleteDraft\s*\(/;
const DELETE_SQL = /delete\s+from\s+(?:(?:public|auth)\.)?(?:documents|versions|drafts|users|local_store_records|ai_summaries|ai_embeddings)\b/i;
// EC-6 (исследование 03.12, W-3): стирание через хранилище транзакции (`tx.store.delete`),
// `.clear('documents')` и курсор. Хранилище транзакции узнаём по ближайшему выше
// `const tx = ….transaction('<стор>'` (у массива — первый стор, он же `tx.store`).
const NOTE_STORES = new Set(['documents', 'versions', 'drafts']);
const DELETE_CLEAR = /\.clear\(\s*['"](?:documents|versions|drafts)['"]|\bcursor\.delete\s*\(/;
export function txStoreDeletesNotes(text: string): boolean {
  for (const m of text.matchAll(/\b(\w+)\.store\.delete\s*\(/g)) {
    const before = text.slice(0, m.index);
    const defs = [...before.matchAll(new RegExp(`\\b(?:const|let)\\s+${m[1]}\\s*=\\s*[\\w.]+\\.transaction\\(\\s*\\[?\\s*['"](\\w+)['"]`, 'g'))];
    const store = defs.at(-1)?.[1];
    if (store && NOTE_STORES.has(store)) return true;
  }
  return false;
}
const isDeleter = (text: string) => { const t = stripComments(text); return DELETE_CALL.test(t) || DELETE_MORE.test(t) || DELETE_SQL.test(t) || DELETE_CLEAR.test(t) || txStoreDeletesNotes(t); };

interface SourceFile { path: string; text: string }

export function evaluateDeleteGate(files: readonly SourceFile[], deleters: Readonly<Record<string, string>>): string[] {
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (!isDeleter(f.text)) continue;
    seen.add(f.path);
    const reason = deleters[f.path];
    if (reason === undefined) findings.push(`${f.path}: стирающий вызов вне DELETERS — удаляй через deleteArchiveSession/StorageService.deleteDocument или впиши файл с причиной`);
    else if (reason.trim() === '') findings.push(`${f.path}: строка DELETERS без причины`);
  }
  for (const path of Object.keys(deleters)) {
    if (!seen.has(path)) findings.push(`${path}: в DELETERS, но ничего не стирает — убери строку`);
  }
  return findings;
}

/** Все места, которые стирают навсегда. Входы интерфейса — через общие точки. */
const DELETERS: Readonly<Record<string, string>> = {
  'src/core/storage/localDb.ts':
    'ядро базы: deleteLocalDatabase и уборка после удаления аккаунта (processPendingPurges, по метке после подтверждения сервера)',
  'src/core/services/LocalDocumentService.ts':
    'локальный примитив удаления строки (docStore.delete) вместе с задачей удаления в облаке; зовётся из LocalStorageService',
  'src/features/auth/services/localDataInventory.ts':
    'clearOtherUserData: строки ЧУЖИХ аккаунтов на этом устройстве, по guestId; свои не трогает',
  'src/features/auth/services/migrateDocuments.ts':
    'перенос гостевых заметок в аккаунт: строка гостя удаляется только после подтверждённой записи в базу аккаунта (AG-5)',
  'src/core/services/LocalStorageService.ts':
    'обёртка локального удаления; зовётся только из StorageService и отката копии в CloudSyncService',
  'src/core/services/StorageService.ts':
    'общая точка удаления заметки: замок строки, отложенное удаление в облаке (PR-1), уборка производных',
  'src/core/services/DocumentService.ts':
    'облачный примитив; зовут StorageService/CloudSyncService и админский DatabaseExplorer',
  'src/core/services/CloudSyncService.ts':
    'откат только что скачанной копии при принятом посреди скачивания удалении; дренаж отложенного удаления',
  'src/features/archive/services/archiveCrud.ts':
    'deleteArchiveSession — все входы удаления из корзины; перечитывает строку (trashState) перед удалением (дейлик 29.11 Н-1)',
  'src/features/writing/services/SessionDeleteService.ts':
    'удаление заметки с экрана письма — через StorageService.deleteDocument',
  'src/features/auth/services/AuthService.ts':
    'выход со стиранием и удаление аккаунта: метка до стирания, отказ — LocalWipeFailedError, следующий старт доделывает',
  'src/features/auth/services/lostSessionWipe.ts':
    'стирание после обрыва сессии: подтверждение человека, проверка входа до и после, ключ возвращается на отказе (DA-3)',
  'src/core/data/types.ts':
    'объявления методов DataProvider (deleteAll*, deleteDraft, deleteVersionsBatch) — без вызова',
  'src/core/data/providers/drafts.ts':
    'облачный примитив черновика; зовёт draftWriter после сохранения версии',
  'src/core/data/providers/embeddings.ts':
    'облачные примитивы векторов (по заметке и «стереть все»); зовут уборка производных и «Стереть все данные ИИ»',
  'src/core/data/providers/summaries.ts':
    'облачные примитивы сводок (по заметке и «стереть все»); зовут уборка производных и «Стереть все данные ИИ»',
  'src/core/services/ConflictResolver.ts':
    'версии оригинала после форка (tx на versions): только те, что ушли в форк (seenByFork) и расходятся с облаком по содержимому (cloudFetched && forkCopied)',
  'src/core/data/providers/versions.ts':
    'облачный примитив пачки версий; зовёт LocalVersionService при сжатии истории',
  'src/core/data/providers/localStore.ts':
    'облачные примитивы хранилищ ИИ; зовут дренаж журнала удалений и «Стереть все данные ИИ»',
  'src/core/services/LocalStoreSyncService.ts':
    'дренаж журнала облачных удалений (scheduleStoreDelete) и надгробий разговоров; ставят только уборки с причиной',
  'src/core/services/LocalVersionService.ts':
    'сжатие истории: удаляет в облаке только те номера версий, что сжаты локально',
  'src/features/writing/services/draftWriter.ts':
    'черновик удаляется только после подтверждённой записи версии',
  'src/features/settings/components/AccountAISection.tsx':
    '«Стереть все данные ИИ» — явное нажатие с подтверждением; частичный сбой — подозрение 5 дейлика 30.11',
  'api/account.ts':
    'удаление аккаунта (самоудаление и админка) одной транзакцией; подозрение 1 дейлика 30.11 — ответ при нуле строк',
  'src/features/ai/components/DatabaseExplorer.tsx':
    'админский обозреватель облачной базы: удаление строки по явному нажатию админа с подтверждением',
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
  return [...walk(SRC), ...walk(join(process.cwd(), 'api'))]
    .map(p => ({ path: toPosix(relative(process.cwd(), p)), text: readFileSync(p, 'utf8') }))
    .filter(f => !f.path.startsWith('src/test/') && !f.path.startsWith('src/testing/'));
}

describe('ворота «разрушающее удаление»: каждый стирающий вызов — в DELETERS с причиной', () => {
  const files = loadSources();

  it('гейт не слепой: стирающих мест больше пяти', () => {
    expect(files.filter(f => isDeleter(f.text)).length).toBeGreaterThan(5);
  });

  it('в репозитории нет стирающих вызовов вне DELETERS и протухших строк', () => {
    expect(evaluateDeleteGate(files, DELETERS)).toEqual([]);
  });

  it('самопроверка: новый вход — находка; пустая причина и протухшая строка — находки; комментарий не считается', () => {
    expect(evaluateDeleteGate([{ path: 'src/x.tsx', text: 'await StorageService.deleteDocument(uid, id);' }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: "await db.delete('documents', id);" }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: "await tx.objectStore('documents').delete(id);" }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: 'await DataProvider.deleteAllSummaries(uid);' }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'api/x.ts', text: "await pool.query('DELETE FROM public.documents WHERE user_id = $1', [uid]);" }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'api/x.ts', text: "await pool.query('delete from documents where user_id = $1', [uid]);" }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'api/x.ts', text: "await pool.query('DELETE FROM public.ai_cooldown WHERE uid = $1', [uid]);" }], {})).toEqual([]);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: 'await wipeDeviceDataForUid(uid);' }], { 'src/x.ts': ' ' })).toEqual(['src/x.ts: строка DELETERS без причины']);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: 'const a = 1;' }], { 'src/x.ts': 'причина' })).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: '// StorageService.deleteDocument(uid, id)\nconst a = 1;' }], {})).toEqual([]);
  });

  // EC-6: формы, которых прежний скан не видел. Мутация: убрать txStoreDeletesNotes или
  // DELETE_CLEAR из isDeleter — красный.
  it('самопроверка: tx.store.delete на версиях, clear(documents), курсор — находки; tx на очереди — нет', () => {
    const versionsTx = "const tx = db.transaction('versions', 'readwrite');\nawait tx.store.delete(v.id);";
    const queueTx = "const tx = db.transaction('syncQueue', 'readwrite');\nawait tx.store.delete(t.id);";
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: versionsTx }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: "await db.clear('documents');" }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: 'void cursor.delete();' }], {})).toHaveLength(1);
    expect(evaluateDeleteGate([{ path: 'src/x.ts', text: queueTx }], {})).toEqual([]);
  });

});
