// AR-1: забор пишет в общую для вкладок базу, а событие живёт во вкладке — открытый
// архив соседней вкладки узнаёт о пришедшем через канал.
// Мутации: убрать postMessage в emitDomainEvent → «свой забор уходит» красный;
// убрать onmessage → «забор соседней вкладки доходит» красный; в onmessage звать
// emitDomainEvent вместо deliver → «обратно не пересылается» красный (эхо).
import { describe, it, expect } from 'vitest';
import { waitFor } from '@testing-library/react';
import { onDomainEvent, emitDomainEvent, type DomainEvent } from '../domainEvents';

const CHANNEL = 'jw-notes-pulled';

describe('AR-1: sync.notesPulled между вкладками', () => {
  it('забор соседней вкладки доходит до подписчиков этой', async () => {
    const got: DomainEvent[] = [];
    const off = onDomainEvent(e => { got.push(e); });
    const other = new BroadcastChannel(CHANNEL);
    other.postMessage({ userId: 'u_ar1', ids: ['x', 7] });
    await waitFor(() => expect(got).toEqual([{ type: 'sync.notesPulled', userId: 'u_ar1', ids: ['x'] }]));
    other.close();
    off();
  });

  it('свой забор уходит в канал, а пришедшее из канала обратно не пересылается', async () => {
    const off = onDomainEvent(() => {});
    const other = new BroadcastChannel(CHANNEL);
    const third = new BroadcastChannel(CHANNEL);
    const seen: unknown[] = [];
    third.onmessage = m => { seen.push(m.data); };
    emitDomainEvent({ type: 'sync.notesPulled', userId: 'u_ar1', ids: ['y'] });
    await waitFor(() => expect(seen).toEqual([{ userId: 'u_ar1', ids: ['y'] }]));
    other.postMessage({ userId: 'u_ar1', ids: ['z'] });
    await waitFor(() => expect(seen).toHaveLength(2));
    await new Promise(r => setTimeout(r, 50));
    expect(seen).toHaveLength(2);
    other.close();
    third.close();
    off();
  });
});
