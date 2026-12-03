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
  it('КОНТРОЛЬ: окно (не лист) не сдвигается', () => {
    render(<ModalShell open onClose={() => {}} labelId="m" variant="modal"><h2 id="m">dialog</h2></ModalShell>);
    expect((screen.getAllByRole('dialog').at(-1) as HTMLElement).style.marginBottom).toBe('');
  });
});
