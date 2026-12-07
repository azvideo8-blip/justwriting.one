import { reportError } from '../../shared/errors/reportError';

export type DomainEvent =
  | { type: 'note.deleted'; documentId: string }
  | { type: 'note.trashed'; documentId: string }
  | { type: 'note.restored'; documentId: string }
  | { type: 'note.saved'; documentId?: string | undefined; userId?: string | undefined }
  | { type: 'note.excludedFromAI'; documentId: string; excluded: boolean }
  | { type: 'account.reset'; userId?: string }
  | { type: 'sync.restoredFromCloud'; userId: string }
  // MV-6a: забор применил заметки с другого устройства. `ids` — uuid применённых
  // строк; старый путь забора их не знает и шлёт событие без них.
  | { type: 'sync.notesPulled'; userId: string; ids?: string[] | undefined }
  | { type: 'ai.indexPending'; userId?: string }
  // Черновик гостя переехал на аккаунт. Слой письма подхватывает и отправляет
  // его в облако: `auth` не должен знать про `writing` (ARCHITECTURE.md).
  | { type: 'draft.migrated'; userId: string };

type DomainEventHandler = (e: DomainEvent) => void | Promise<void>;

const handlers = new Set<DomainEventHandler>();

// Забор пишет в общую для вкладок базу, а событие живёт во вкладке: открытый архив
// соседней вкладки узнаёт о пришедшем через канал (дейлик 07.12, подозрение 1).
// Пришедшее из канала раздаётся только своим подписчикам — обратно не пересылается.
let pulledChannel: BroadcastChannel | null | undefined;
function getPulledChannel(): BroadcastChannel | null {
  if (pulledChannel !== undefined) return pulledChannel;
  pulledChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('jw-notes-pulled');
  if (pulledChannel) {
    (pulledChannel as { unref?: () => void }).unref?.();
    pulledChannel.onmessage = (m: MessageEvent) => {
      const d = m.data as { userId?: unknown; ids?: unknown } | null;
      if (typeof d?.userId !== 'string') return;
      const ids = Array.isArray(d.ids) ? d.ids.filter((x): x is string => typeof x === 'string') : undefined;
      deliver({ type: 'sync.notesPulled', userId: d.userId, ids });
    };
  }
  return pulledChannel;
}

export function onDomainEvent(fn: DomainEventHandler): () => void {
  getPulledChannel();
  handlers.add(fn);
  return () => {
    handlers.delete(fn);
  };
}

export function emitDomainEvent(e: DomainEvent): void {
  deliver(e);
  if (e.type === 'sync.notesPulled') {
    try {
      getPulledChannel()?.postMessage({ userId: e.userId, ids: e.ids });
    } catch (err) {
      reportError(err, { action: 'domainEvent_broadcast_failed', eventType: e.type });
    }
  }
}

function deliver(e: DomainEvent): void {
  for (const h of handlers) {
    try {
      const res = h(e);
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(err => {
          reportError(err, { action: 'domainEvent_handler_failed', eventType: e.type });
        });
      }
    } catch (err) {
      reportError(err, { action: 'domainEvent_handler_failed', eventType: e.type });
    }
  }
}

/** For tests only */
export function _resetDomainEventHandlersForTests(): void {
  handlers.clear();
}
