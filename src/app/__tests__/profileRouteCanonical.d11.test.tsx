// Разовый аудит 11.12 (Н-2): /me и /profile ведут на профиль своего макета, search и hash
// сохраняются. Мутация: убрать Navigate в ProfileRoute — красные «чужой адрес».
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppRoutes } from '../AppRoutes';

const layout = vi.hoisted(() => ({ mode: 'mobile' as 'mobile' | 'desktop' }));
vi.mock('../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => ({ layoutMode: layout.mode }) }));
vi.mock('../../features/auth/hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ user: null, profile: null, isGuest: true }) }));
const Where = ({ id }: { id: string }) => {
  const l = useLocation();
  return <div data-testid={id}>{`${l.pathname}${l.search}${l.hash}`}</div>;
};
vi.mock('../pages/MobileMePage', () => ({ MobileMePage: () => <Where id="me-page" /> }));
vi.mock('../pages/ProfilePage', () => ({ ProfilePage: () => <Where id="profile-page" /> }));

const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><AppRoutes /></MemoryRouter>);

describe('профиль: адрес своего макета', () => {
  it('телефон, чужой адрес /profile → /me с search и hash', async () => {
    layout.mode = 'mobile';
    at('/profile?x=1#anchor');
    expect((await screen.findByTestId('me-page')).textContent).toBe('/me?x=1#anchor');
  });
  it('десктоп, чужой адрес /me → /profile с search и hash', async () => {
    layout.mode = 'desktop';
    at('/me?x=1#anchor');
    expect((await screen.findByTestId('profile-page')).textContent).toBe('/profile?x=1#anchor');
  });
  it('свои адреса остаются на месте', async () => {
    layout.mode = 'mobile';
    at('/me');
    expect((await screen.findByTestId('me-page')).textContent).toBe('/me');
    layout.mode = 'desktop';
    at('/profile');
    expect((await screen.findByTestId('profile-page')).textContent).toBe('/profile');
  });
});
