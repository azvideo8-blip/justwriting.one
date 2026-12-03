// EC-12 (исследование 03.12, Г-2): «в корзину» и «удалить» поднимали эпоху портрета
// только внутри уборки производных (после ленивых импортов) — идущий проход портрета
// успевал отправить разделы по снимку со сведениями этой заметки. Теперь сразу, как
// при «скрыть» (H-1). Мутация: убрать invalidatePortrait из ветки note.trashed — красный.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { emitDomainEvent, _resetDomainEventHandlersForTests } from '../../../core/events/domainEvents';
import { getPortraitEpoch } from '../../../core/ai/portraitEpoch';

vi.mock('../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));

import { initAiDomainEvents } from '../subscribeDomainEvents';

describe('EC-12 Г-2: эпоха портрета при корзине и удалении', () => {
  let off: (() => void) | null = null;
  afterEach(() => { off?.(); off = null; _resetDomainEventHandlersForTests(); });

  it.each(['note.trashed', 'note.deleted'] as const)('%s — эпоха поднята синхронно, до уборки', (type) => {
    off = initAiDomainEvents();
    const before = getPortraitEpoch();
    emitDomainEvent({ type, documentId: 'doc_ec12' });
    expect(getPortraitEpoch()).toBeGreaterThan(before);
  });
});
