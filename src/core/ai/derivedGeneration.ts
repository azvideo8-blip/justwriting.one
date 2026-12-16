/**
 * Аудит 13.12 (правило 5, Н-1/Н-5): производное ИИ (сводка, вектор, дайджест месяца),
 * начатое до уборки, не пишется после неё. Ответ модели идёт секунды; за это время
 * человек нажимает «Удалить разбор» или «Удалить все данные ИИ», скрывает заметку —
 * и старый ответ возвращал строку локально и в облако.
 *
 * Писатель берёт страж (`derivedWriteGuard`/`derivedRunGuard`) ДО вызова модели или
 * чтения облака; локальная запись — только `putDerived` (core/ai/derivedWrite), облачная
 * сверяется со стражем перед отправкой. Поднимают: уборка заметки (`purgeNoteDerivatives` —
 * скрытие, корзина, удаление, «Удалить разбор») и стирание всех данных ИИ.
 *
 * В localStorage — соседняя вкладка видит; плюс копия в памяти — сбой записи в
 * хранилище не делает отметку прежней в этой вкладке.
 */
interface Gen { all: number; notes: Record<string, number> }

const mem: Gen = { all: 0, notes: {} };

const key = (uid: string | null | undefined) => `ai_derived_gen_${uid ?? 'guest'}`;

function read(uid: string | null | undefined): Gen {
  try {
    const g = JSON.parse(localStorage.getItem(key(uid)) ?? 'null') as Partial<Gen> | null;
    return { all: Number(g?.all) || 0, notes: g?.notes && typeof g.notes === 'object' ? g.notes : {} };
  } catch {
    return { all: 0, notes: {} };
  }
}

/** Уборка одной заметки (`noteId`) или всех данных ИИ (без него). */
export function bumpDerivedGeneration(uid: string | null | undefined, noteId?: string): void {
  const g = read(uid);
  // Стирание всего сбрасывает счётчики заметок: отметка заметки включает `all`.
  if (noteId) {
    g.notes[noteId] = Math.max(g.notes[noteId] ?? 0, mem.notes[noteId] ?? 0) + 1;
    mem.notes[noteId] = g.notes[noteId];
  } else {
    g.all = Math.max(g.all, mem.all) + 1;
    g.notes = {};
    mem.all = g.all;
  }
  try { localStorage.setItem(key(uid), JSON.stringify(g)); } catch { /* намеренно: в этой вкладке держит mem */ }
}

/** Отметка до вызова модели; `noteIds` — заметки, из которых собрано производное. */
function derivedStamp(uid: string | null | undefined, noteIds: readonly string[]): string {
  const g = read(uid);
  return JSON.stringify([
    Math.max(g.all, mem.all),
    ...noteIds.map(id => Math.max(g.notes[id] ?? 0, mem.notes[id] ?? 0)),
  ]);
}

/** Аудит 13.12 (Н-1): передаётся писателю; `current()` — `false`, если с начала
 *  разбора была уборка: ничего не пишем ни локально, ни в облако. `current(ids)` —
 *  ещё и уборка этих заметок (аудит 16.12: `putDerived` досылает оба номера заметки
 *  строки — местный и uuid). */
export interface DerivedWriteGuard { current?: (noteIds?: readonly string[]) => boolean }

export function derivedWriteGuard(uid: string | null | undefined, noteIds: readonly string[]): Required<DerivedWriteGuard> {
  const run = derivedRunGuard(uid);
  return { current: (more = []) => run.current([...noteIds, ...more]) };
}

/** Аудит 15.12-2: страж целого прохода (забор из облака) — снимок поколений в начале,
 *  `current(noteIds)` — не было ли с тех пор стирания всего или уборки этих заметок.
 *  Заметки забора заранее не известны, поэтому снимок — всех сразу. */
export interface DerivedRunGuard { current: (noteIds?: readonly string[]) => boolean }

export function derivedRunGuard(uid: string | null | undefined): DerivedRunGuard {
  const g = read(uid);
  const all0 = Math.max(g.all, mem.all);
  const notes0: Record<string, number> = { ...g.notes };
  for (const [id, n] of Object.entries(mem.notes)) notes0[id] = Math.max(notes0[id] ?? 0, n);
  return {
    current: (noteIds = []) => derivedStamp(uid, noteIds) === JSON.stringify([all0, ...noteIds.map(id => notes0[id] ?? 0)]),
  };
}
