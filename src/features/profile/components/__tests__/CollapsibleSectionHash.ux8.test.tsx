// UX-8: «Открыть» из тоста ведёт на раздел по якорю — закрытый раздел открывается сам, но
// только по своему якорю. Мутация: убрать ветку openOnHash → первый тест красный.
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CollapsibleSection } from '../CollapsibleSection';

describe('CollapsibleSection openOnHash (UX-8)', () => {
  beforeEach(() => { localStorage.clear(); window.history.replaceState(null, '', '/profile'); });

  it('адрес с якорем раздела — раздел открыт, хотя по умолчанию закрыт и сохранено «закрыт»', () => {
    localStorage.setItem('sec_x', 'false');
    window.history.replaceState(null, '', '/profile#dialogue-insights');
    render(<CollapsibleSection title="Insights" storageKey="sec_x" defaultOpen={false} openOnHash="dialogue-insights"><p>inside</p></CollapsibleSection>);
    expect(screen.getByText("inside")).toBeInTheDocument();
  });
  it('без якоря или с чужим — по-прежнему закрыт', () => {
    const { unmount } = render(<CollapsibleSection title="Insights" storageKey="sec_y" defaultOpen={false} openOnHash="dialogue-insights"><p>inside</p></CollapsibleSection>);
    expect(screen.queryByText("inside")).toBeNull();
    unmount();
    window.history.replaceState(null, '', '/profile#other');
    render(<CollapsibleSection title="Insights" storageKey="sec_y" defaultOpen={false} openOnHash="dialogue-insights"><p>inside</p></CollapsibleSection>);
    expect(screen.queryByText("inside")).toBeNull();
  });
});
