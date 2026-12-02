// UX-5: «Обсудить с ИИ» из заметки — вход в `/ai?doc=<id>`; у скрытой от ИИ заметки и вне
// провайдера входа нет; в списке действий пункт стоит только при обработчике и не у скрытой.
// Мутации: убрать проверку excludedFromAI в useDiscussNote → тест 2 красный;
// убрать `exclusion?.excluded !== true` в buildNoteActions → тест 4 красный.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { DiscussNoteProvider, useDiscussNote } from '../useDiscussNote';
import { buildNoteActions } from '../../components/noteActions';

function Probe({ children }: { children: ReactNode }) {
  const loc = useLocation();
  return <><span data-testid="loc">{loc.pathname}{loc.search}</span>{children}</>;
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/archive']}>
    <DiscussNoteProvider><Probe>{children}</Probe></DiscussNoteProvider>
  </MemoryRouter>
);

describe('useDiscussNote', () => {
  it('ведёт в /ai?doc=<id>', () => {
    const { result } = renderHook(() => useDiscussNote({ id: 'doc-1' }), { wrapper });
    expect(result.current).toBeTypeOf('function');
    act(() => result.current!());
    expect(document.querySelector('[data-testid="loc"]')?.textContent).toBe('/ai?doc=doc-1');
  });
  it('скрытой от ИИ заметке входа нет', () => {
    const { result } = renderHook(() => useDiscussNote({ id: 'doc-1', excludedFromAI: true }), { wrapper });
    expect(result.current).toBeUndefined();
  });
  it('вне провайдера и без заметки входа нет', () => {
    const outside = renderHook(() => useDiscussNote({ id: 'doc-1' }), { wrapper: ({ children }) => <MemoryRouter>{children}</MemoryRouter> });
    expect(outside.result.current).toBeUndefined();
    const none = renderHook(() => useDiscussNote(null), { wrapper });
    expect(none.result.current).toBeUndefined();
  });
});

describe('buildNoteActions: discussAi', () => {
  const storage = { uploading: false, downloading: false, requestLocal: vi.fn(), requestCloud: vi.fn(), requestExclusion: vi.fn() };
  const base = { t: (k: string) => k, doc: { localId: 'l1', hasLocal: true, hasCloud: false }, userId: 'u1', storage, onOpen: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };
  const ids = (xs: ReturnType<typeof buildNoteActions>) => xs.flatMap(x => (x.kind === 'action' ? [x.id] : []));
  it('пункт есть при обработчике, нет без него', () => {
    expect(ids(buildNoteActions({ ...base, onDiscuss: vi.fn() }))).toContain('discussAi');
    expect(ids(buildNoteActions(base))).not.toContain('discussAi');
  });
  it('у скрытой от ИИ — нет, даже с обработчиком', () => {
    const exclusion = { excluded: true, loading: false, onClick: vi.fn() };
    expect(ids(buildNoteActions({ ...base, onDiscuss: vi.fn(), exclusion }))).not.toContain('discussAi');
  });
});
