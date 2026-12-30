/** Слово tinyasr. `join` — пишется слитно с предыдущим; "\n" и "\n\n" — разрыв
 *  строки и абзаца (абзацы ставит tinypar). */
export interface AsrWord {
  text: string;
  join?: boolean;
}

/** Событие сессии tinyasr (`tinyasr_session_push` / `_finish` отдают их JSON-массивом). */
export type AsrEvent =
  | { type: 'commit'; words: AsrWord[] }
  | { type: 'replace'; words: AsrWord[] }
  | { type: 'partial'; open: AsrWord[]; tail: AsrWord[] }
  | { type: string };

export interface AsrState {
  /** Закреплённые слова всей записи. */
  committed: AsrWord[];
  /** Открытое предложение и хвост: ещё могут поменяться. */
  pending: AsrWord[];
}

export const emptyAsrState = (): AsrState => ({ committed: [], pending: [] });

/** Похоже ли скачанное на файл движка. На отсутствующий `/asr/*` nginx отдаёт
 *  index.html с 200 (try_files), портал Wi-Fi — свою страницу: такое в кэш не
 *  кладётся, иначе распознавание на устройстве сломано навсегда (ревью 0.11.63). */
export function looksLikeAsrFile(name: string, buf: ArrayBuffer, contentType: string | null): boolean {
  if (contentType?.includes('text/html')) return false;
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  // Wasm браузер отдаёт уже раскодированным (Content-Encoding) — магия видна всегда.
  if (name.endsWith('.wasm')) return b[0] === 0x00 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;
  // .gz сервер мог отдать с Content-Encoding (тогда байты уже распакованы): главное — не страница.
  return b.length > 0 && b[0] !== 0x3c && !(b[0] === 0xef && b[3] === 0x3c);
}

const isBreak = (w: AsrWord) => w.text === '\n' || w.text === '\n\n';

/** Слова в текст: пробел между словами, кроме слитных и соседних с разрывом. */
export function asrWordsToText(words: AsrWord[]): string {
  let out = '';
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (isBreak(w)) out = out.trimEnd() + w.text;
    else out += (i > 0 && !w.join && prev && !isBreak(prev) ? ' ' : '') + w.text;
  });
  return out.trim();
}

/** `replace` — второй проход переписал всё закреплённое (сессия у нас одна на
 *  запись, абзац библиотеки = вся запись), а не добавил к нему. */
export function applyAsrEvents(state: AsrState, events: AsrEvent[]): AsrState {
  let { committed, pending } = state;
  for (const e of events) {
    if (e.type === 'commit' && 'words' in e) { committed = [...committed, ...e.words]; pending = []; }
    else if (e.type === 'replace' && 'words' in e) { committed = [...e.words]; pending = []; }
    else if (e.type === 'partial' && 'open' in e) pending = [...e.open, ...e.tail];
  }
  return { committed, pending };
}
