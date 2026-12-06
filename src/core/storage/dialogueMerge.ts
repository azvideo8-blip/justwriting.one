import { randomUUID } from './localDb';
import type { AIDialogue, DialogueMessage } from './localDb';

// S-29: слияние двух реплик одного диалога вместо last-writer-wins.
// Прежнее правило («облако свежее — перезаписать») молча теряло ход того
// устройства, которое ответило вторым. S-34: модуль живёт в core, потому что
// слияние нужно и перед выгрузкой (LocalStoreSyncService), а core не
// импортирует features.

/** S-37: маркер записи, сделанной клиентом с id реплик и отметками удаления. */
export const DIALOGUE_SCHEMA = 2 as const;

/**
 * S-37: отметка об удалении старше этого срока снимается — иначе список растёт
 * вечно (две записи на каждую перегенерацию у старых клиентов) и диалог у
 * предела в 4 МБ перестаёт выгружаться. Потолок: реплика, не выходившая в сеть
 * дольше 90 дней, может вернуть удалённую реплику из своей копии.
 */
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * S-37 (хвост П-6, 06.12): надгробия реплик живут не сроком по часам прибора, а числом.
 * Убежавшие на 90 дней часы «протухали» отметки, и удалённая реплика возвращалась из
 * живой копии. Союз по id (отметка — наибольшая); при переполнении уходят самые старые —
 * для одних и тех же входов одинаково на любом приборе, поэтому копии сходятся.
 * ponytail: потолок — копия, пропустившая больше MESSAGE_TOMBSTONE_CAP удалений, может
 * вернуть удалённую реплику; ~55 байт на отметку, 1000 — ~55 КБ при пределе диалога 4 МБ.
 */
export const MESSAGE_TOMBSTONE_CAP = 1000;

type MessageTombstone = { id: string; at: number };

export function unionMessageTombstones(...lists: ReadonlyArray<MessageTombstone[] | undefined>): MessageTombstone[] {
  const byId = new Map<string, number>();
  for (const list of lists) for (const t of list ?? []) byId.set(t.id, Math.max(byId.get(t.id) ?? 0, t.at));
  const idOrder = (x: MessageTombstone, y: MessageTombstone) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  return [...byId].map(([id, at]) => ({ id, at }))
    .sort((x, y) => y.at - x.at || idOrder(x, y))
    .slice(0, MESSAGE_TOMBSTONE_CAP)
    .sort(idOrder);
}

export function newMessageId(): string {
  return randomUUID();
}

// Идентичность реплики, написанной до S-29: (role, content, позиция). Оба
// устройства вычисляют одно и то же по одному и тому же префиксу, поэтому
// старый диалог сливается с самим собой без дублей. Текст участвует только
// при первом вычислении: писатели сохраняют выданный id в запись до любой
// правки на месте (S-36), дальше реплика живёт по сохранённому id.
const LEGACY_PREFIX = 'lg_';

function legacyMessageId(role: string, content: string, index: number): string {
  const s = [role, content, String(index)].join('\u0000');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return LEGACY_PREFIX + h.toString(16).padStart(8, '0') + '_' + index;
}

/**
 * S-58: запись-надгробие диалога — без реплик и заметки, с отметкой удаления.
 * Детерминирована по входу: слияние двух надгробий одного диалога даёт то же.
 */
export function tombstoneDialogue(d: AIDialogue, deletedAt: number): AIDialogue {
  return {
    id: d.id,
    title: '',
    personaId: d.personaId,
    personaName: d.personaName,
    personaEmoji: d.personaEmoji,
    messages: [],
    createdAt: d.createdAt,
    updatedAt: deletedAt,
    deletedAt,
    schema: DIALOGUE_SCHEMA,
  };
}

/**
 * Живое надгробие: отметка стоит и моложе TOMBSTONE_TTL_MS.
 * Аудит 03.12-3 Н-2: возраст — от более поздней из двух отметок. `deletedAt` ставят
 * часы удалившего устройства (отстают — надгробие «протухало» сразу, и разговор
 * воскресал), а `updatedAt` копии из облака — серверная отметка строки (0037).
 * `updatedAt` в отпечаток не входит — повторных выгрузок это не вызывает.
 */
export function isTombstoned(d: AIDialogue, now = Date.now()): boolean {
  return typeof d.deletedAt === 'number' && now - Math.max(d.deletedAt, d.updatedAt ?? 0) <= TOMBSTONE_TTL_MS;
}

/** Репликам без id выдаёт детерминированный id; копии с id возвращает как есть. */
export function withMessageIds(d: AIDialogue): AIDialogue {
  if (d.messages.every(m => !!m.id)) return d;
  return {
    ...d,
    messages: d.messages.map((m, i) => m.id
      ? m
      : { ...m, id: legacyMessageId(m.role, m.content, i), createdAt: (d.createdAt ?? 0) + i }),
  };
}

/**
 * S-37: реплики без id (запись старого клиента, который режет массив без
 * отметок) подбираются к репликам второй стороны по роли и тексту, а не по
 * позиции: после удаления в середине позиции сдвинуты, и позиционный id дал бы
 * дубль каждой реплики за местом удаления. Непарные получают позиционный id.
 */
function adoptIds(x: AIDialogue, y: AIDialogue): AIDialogue {
  if (x.messages.every(m => !!m.id)) return x;
  const pool = y.messages.filter(m => m.id);
  // S-53: id, которые запись уже несёт, заняты. Старый клиент (0.9.28) хранит
  // id у прежних реплик и дописывает новую без id; одинаковый текст («да»)
  // иначе подбирал id прежней реплики, и дедупликация по id съедала новую.
  const used = new Set<string>(x.messages.map(m => m.id).filter((id): id is string => !!id));
  return {
    ...x,
    messages: x.messages.map((m, i) => {
      if (m.id) return m;
      const match = pool.find(p => !used.has(p.id!) && p.role === m.role && p.content === m.content);
      if (!match) return { ...m, id: legacyMessageId(m.role, m.content, i), createdAt: (x.createdAt ?? 0) + i };
      used.add(match.id!);
      return { ...m, id: match.id, createdAt: match.createdAt };
    }),
  };
}

// Варианты одного ответа: союз списков в порядке появления, сначала у более
// свежей копии. ponytail: порядок союза при трёхстороннем слиянии зависит от
// порядка слияний (у вариантов нет своего времени создания); текущий ответ и
// его номер сходятся всегда, порядок листания — нет. Нужен строгий порядок —
// хранить у варианта момент создания.
function unionVariants(a?: string[], b?: string[]): string[] | undefined {
  if (!a && !b) return undefined;
  const out: string[] = [];
  for (const v of [...(a ?? []), ...(b ?? [])]) {
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

// S-36: побеждает более свежая копия реплики (updatedAt ставится при смене
// варианта и перегенерации). Ничья — детерминированно по тексту и вариантам,
// чтобы обе стороны выбрали одну и ту же копию.
function newerOf(x: DialogueMessage, y: DialogueMessage): [DialogueMessage, DialogueMessage] {
  const tx = x.updatedAt ?? 0;
  const ty = y.updatedAt ?? 0;
  if (tx !== ty) return tx > ty ? [x, y] : [y, x];
  const kx = [x.content, ...(x.variants ?? [])].join('\u0000');
  const ky = [y.content, ...(y.variants ?? [])].join('\u0000');
  return kx >= ky ? [x, y] : [y, x];
}

function mergePair(x: DialogueMessage, y: DialogueMessage): DialogueMessage {
  const [base, other] = newerOf(x, y);
  const variants = unionVariants(base.variants, other.variants);
  if (variants && !variants.includes(base.content)) variants.push(base.content);
  return {
    ...base,
    ...(variants ? { variants, variantIndex: variants.indexOf(base.content) } : {}),
    ...(base.reasoning === undefined && other.reasoning !== undefined ? { reasoning: other.reasoning } : {}),
    // К21-3: список материалов хода пишет только новый клиент — у копии со
    // старого устройства поля нет, и оно не должно затирать сохранённое.
    // Ревью К21: и только при том же тексте — «Ответить иначе» держит id реплики,
    // и список старого ответа под новым был бы ложным (и вернул бы его материалы
    // в следующий ход «откуда ты это взял»).
    ...(base.contextDocIds === undefined && other.contextDocIds !== undefined && base.content === other.content ? { contextDocIds: other.contextDocIds } : {}),
    // К21-4: признак «пересказ без ссылок» пишет тот же новый клиент — копия со
    // старого устройства его не несёт, и затирать сохранённое она не должна.
    // Перенос только при том же тексте ответа: перегенерация на другом
    // устройстве даёт новую реплику с большим updatedAt и без признака, и
    // прежняя пометка под новым ответом была бы ложной.
    ...(base.notesClaimNoRef === undefined && other.notesClaimNoRef !== undefined && base.content === other.content
      ? { notesClaimNoRef: other.notesClaimNoRef }
      : {}),
    // CX: таблицу «ссылка → uuid» пишет устройство-автор, в том числе дозаписью
    // у старого ответа (updatedAt реплики при этом не растёт). Копия без таблицы
    // её не затирает; перенос только при том же тексте — у перегенерированного
    // ответа свои ссылки.
    ...(base.citeRefs === undefined && other.citeRefs !== undefined && base.content === other.content
      ? { citeRefs: other.citeRefs }
      : {}),
  };
}

// S-57: курсор извлечения памяти — тот, что дальше всех в союзе реплик, а не
// у копии с более свежим updatedAt: сдвиг курсора updatedAt не поднимает, и
// курсор откатывался, а реплики извлекались второй раз.
function furthestExtractedId(a: AIDialogue, b: AIDialogue, merged: DialogueMessage[]): string | undefined {
  let best: string | undefined;
  let bestIdx = -1;
  for (const id of [a.lastExtractedMessageId, b.lastExtractedMessageId]) {
    if (!id) continue;
    const idx = merged.findIndex(m => m.id === id);
    if (idx > bestIdx) { bestIdx = idx; best = id; }
  }
  return best;
}

// S-36: ключ порядка в хвосте — ход, а не голая реплика: (createdAt вопроса,
// id вопроса, createdAt, id). Два хода с разных устройств в одну миллисекунду
// иначе перемешивались: вопрос A, вопрос B, ответ A, ответ B. Ключ считается
// из самой реплики, не из соседей в массиве и не из союза: ответ, чей вопрос
// удалён, иначе на разных репликах вставал по-разному, и слияние зависело от
// порядка аргументов. Писатели ставят ответу createdAt вопроса + 1 и turnId;
// без turnId (старые реплики, служебные) ход — свой createdAt.
type TurnKey = [number, string, number, string];

function turnKey(m: DialogueMessage): TurnKey {
  const at = m.createdAt ?? 0;
  if (m.role === 'user' && m.type !== 'system') return [at, m.id!, at, m.id!];
  return m.turnId ? [at - 1, m.turnId, at, m.id!] : [at, '', at, m.id!];
}

function compareKeys(x: TurnKey, y: TurnKey): number {
  for (let i = 0; i < 4; i++) {
    const a = x[i]!;
    const b = y[i]!;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v as object).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])]));
  }
  return v;
}

/** Содержимое записи без updatedAt, с устойчивым порядком ключей — для «а изменилось ли». */
export function dialogueFingerprint(d: AIDialogue): string {
  const { updatedAt: _u, ...rest } = d;
  return JSON.stringify(canonical(rest));
}

/**
 * союз реплик по id за минусом удалённых с обеих сторон; общий префикс хранит
 * порядок, хвост после расхождения сортируется по ходам (разные часы
 * переставляют хвост, но не уносят ход), скаляры — LWW по updatedAt.
 *
 * S-34: если результат отличается от облачной копии (`cloud`), updatedAt
 * ставится по часам сейчас и строго позже обоих входов — инкрементальный забор
 * на других устройствах берёт только `updatedAt > since`, и союз со старой
 * отметкой до них не доезжал. Совпал с облаком — отметка облака, иначе каждый
 * забор перезаписывал и выгружал бы запись заново.
 */
export function mergeDialogues(local: AIDialogue, cloud: AIDialogue, now = Date.now()): AIDialogue {
  // S-58: удаление побеждает. Ходы, дописанные на другом устройстве после
  // удаления, пропадают — это и значит «удалить»; подтверждение в интерфейсе
  // говорит, что действие необратимо.
  // П-6 (аудит 06.12): решение — по наличию отметки удаления, не по её возрасту на
  // часах прибора: убежавшие на 90 дней часы «протухали» надгробие, и удалённый
  // разговор воскресал из живой копии. Срок (isTombstoned) — только уборка в list().
  /*gate:clock-rule*/
  const localDeleted = typeof local.deletedAt === 'number';
  const cloudDeleted = typeof cloud.deletedAt === 'number';
  if (localDeleted || cloudDeleted) {
    const deletedAt = Math.max(localDeleted ? local.deletedAt! : 0, cloudDeleted ? cloud.deletedAt! : 0);
    const source = (local.updatedAt ?? 0) >= (cloud.updatedAt ?? 0) ? local : cloud;
    const result = tombstoneDialogue({ ...source, createdAt: Math.min(local.createdAt ?? 0, cloud.createdAt ?? 0) }, deletedAt);
    result.updatedAt = dialogueFingerprint(result) === dialogueFingerprint(cloud)
      ? (cloud.updatedAt ?? 0)
      : Math.max(now, (local.updatedAt ?? 0) + 1, (cloud.updatedAt ?? 0) + 1);
    return result;
  }
  /*endgate:clock-rule*/
  const a = adoptIds(local, cloud);
  const b = adoptIds(cloud, local);
  const aNewer = (a.updatedAt ?? 0) >= (b.updatedAt ?? 0);
  const newer = aNewer ? a : b;

  // S-37: надгробия реплик — союз с потолком по числу, без часов прибора.
  const deletedMessages = unionMessageTombstones(a.deletedMessages, b.deletedMessages);
  const tomb = new Set(deletedMessages.map(t => t.id));

  let common = 0;
  while (common < a.messages.length && common < b.messages.length && a.messages[common]?.id === b.messages[common]?.id) common++;

  const seen = new Set<string>();
  const prefix: DialogueMessage[] = [];
  for (let i = 0; i < common; i++) {
    const mine = aNewer ? a.messages[i]! : b.messages[i]!;
    const theirs = aNewer ? b.messages[i]! : a.messages[i]!;
    if (!mine.id || tomb.has(mine.id) || seen.has(mine.id)) continue;
    seen.add(mine.id);
    prefix.push(mergePair(mine, theirs));
  }

  const tailSource = [...a.messages.slice(common), ...b.messages.slice(common)];
  const tailById = new Map<string, DialogueMessage>();
  for (const m of tailSource) {
    if (!m.id || tomb.has(m.id) || seen.has(m.id)) continue;
    const known = tailById.get(m.id);
    tailById.set(m.id, known ? mergePair(known, m) : m);
  }
  const tail = [...tailById.values()].sort((x, y) => compareKeys(turnKey(x), turnKey(y)));

  const messages = [...prefix, ...tail];
  const extracted = furthestExtractedId(a, b, messages);

  const result: AIDialogue = {
    ...newer,
    messages,
    createdAt: Math.min(a.createdAt ?? 0, b.createdAt ?? 0),
    updatedAt: 0,
    schema: DIALOGUE_SCHEMA,
  };
  if (deletedMessages.length) result.deletedMessages = deletedMessages;
  else delete result.deletedMessages;
  if (extracted) result.lastExtractedMessageId = extracted;
  else delete result.lastExtractedMessageId;
  result.updatedAt = dialogueFingerprint(result) === dialogueFingerprint(b)
    ? (b.updatedAt ?? 0)
    : Math.max(now, (a.updatedAt ?? 0) + 1, (b.updatedAt ?? 0) + 1);
  return result;
}

/** Нужно писателям: id и момент создания ставятся при создании реплики. */
export function stampMessage(m: DialogueMessage, now = Date.now()): DialogueMessage {
  return { ...m, id: m.id ?? newMessageId(), createdAt: m.createdAt ?? now };
}
