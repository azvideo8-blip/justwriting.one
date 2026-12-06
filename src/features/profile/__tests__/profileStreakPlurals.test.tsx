import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProfileHero } from '../components/ProfileHero';
import { LanguageProvider } from '../../../shared/i18n';
import type { UserProfile } from '../../../shared/types/common';
import type { AppUser } from '../../../core/auth/types';

import { ToastProvider } from '../../../shared/components/Toast';

function renderWithRussian(ui: React.ReactElement) {
  localStorage.setItem('language', 'ru');
  return render(
    <ToastProvider>
      <LanguageProvider>
        {ui}
      </LanguageProvider>
    </ToastProvider>
  );
}

const mockUser: AppUser = {
  uid: 'u1',
  email: 'test@example.com',
  displayName: 'Иван',
  photoURL: null,
  metadata: {
    creationTime: new Date().toISOString(),
    lastSignInTime: null,
  },
};

describe('L-14: Profile streak pluralization and consistent numbers', () => {
  it('ProfileHero renders correct Russian plural for streak 1, 2, 5', () => {
    // Streak 1: 1 день
    const profile1 = { uid: 'u1', email: '', nickname: 'Иван'} as UserProfile;
    const { unmount: unmount1 } = renderWithRussian(
      <ProfileHero user={mockUser} profile={profile1} isGuest={false} streakDays={1} onStartSession={() => {}} />
    );
    expect(screen.getByText('1 день')).toBeInTheDocument();
    unmount1();

    // Streak 2: 2 дня
    const profile2 = { uid: 'u1', email: '', nickname: 'Иван'} as UserProfile;
    const { unmount: unmount2 } = renderWithRussian(
      <ProfileHero user={mockUser} profile={profile2} isGuest={false} streakDays={2} onStartSession={() => {}} />
    );
    expect(screen.getByText('2 дня')).toBeInTheDocument();
    unmount2();

    // Streak 5: 5 дней
    const profile5 = { uid: 'u1', email: '', nickname: 'Иван'} as UserProfile;
    const { unmount: unmount5 } = renderWithRussian(
      <ProfileHero user={mockUser} profile={profile5} isGuest={false} streakDays={5} onStartSession={() => {}} />
    );
    expect(screen.getByText('5 дней')).toBeInTheDocument();
    unmount5();
  });

  it('ProfileHero: пустая серия — строки нет, а не «0 дней» (D-9)', () => {
    const fresh = { uid: 'u1', email: '', nickname: 'Иван' } as UserProfile;
    renderWithRussian(<ProfileHero user={mockUser} profile={fresh} isGuest={false} streakDays={0} onStartSession={() => {}} />);
    expect(screen.queryByText('0 дней')).not.toBeInTheDocument();
  });
});
