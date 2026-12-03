// Аудит 03.12 обл. 8 (подозрение 1): лист прижат к низу и о клавиатуре iPhone не знал.
// Мутация: снять marginBottom у листа — красный.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../hooks/useKeyboardState', () => ({ useKeyboardState: () => ({ up: true, overlay: 300 }) }));
vi.mock('../../hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: 'mobile' }) }));

import { ModalShell } from '../ModalShell';

describe('лист над клавиатурой', () => {
  it('клавиатура поднята — лист поднят на её высоту', () => {
    render(<ModalShell open onClose={() => {}} labelId="t" variant="sheet"><h2 id="t">sheet</h2></ModalShell>);
    expect((screen.getByRole('dialog') as HTMLElement).style.marginBottom).toBe('300px');
  });
  // Ревью 0.11.36: лист на весь экран — ниже на высоту клавиатуры, верх не уходит за экран.
  // Мутация: снять height у fullHeight — красный.
  it('лист на весь экран при клавиатуре — ниже на её высоту', () => {
    render(<ModalShell open onClose={() => {}} labelId="f" variant="sheet" fullHeight><h2 id="f">full</h2></ModalShell>);
    const el = screen.getAllByRole('dialog').at(-1) as HTMLElement;
    expect(el.style.height).toBe('calc(100dvh - 300px)');
    expect(el.style.maxHeight).toBe('calc(100dvh - 300px)');
  });
  it('КОНТРОЛЬ: окно (не лист) не сдвигается', () => {
    render(<ModalShell open onClose={() => {}} labelId="m" variant="modal"><h2 id="m">dialog</h2></ModalShell>);
    expect((screen.getAllByRole('dialog').at(-1) as HTMLElement).style.marginBottom).toBe('');
  });
});
