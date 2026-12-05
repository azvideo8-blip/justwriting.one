// Дейлик 05.12, подозрение 3: ритм часов и «обычный час» профиля — из одного
// источника (`getSittingTimes`): час каждого подхода, а не один час на заметку.
// Мутация: в HourRhythm брать час `sessionStartTime` — пик 23:00, красный.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HourRhythm } from '../HourRhythm';
import type { Session } from '../../../../types';

vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));

const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0).getTime();

describe('ритм часов', () => {
  it('пик — час, в который писали чаще, а не час последней правки', () => {
    const note: Session = {
      id: 'n1', userId: 'u1', content: '', duration: 0, wordCount: 30, charCount: 0, wpm: 0,
      createdAt: new Date(at(3, 23)), sessionStartTime: at(3, 23),
      sittings: [
        { id: 'v1', documentId: 'n1', version: 1, savedAt: at(1, 7), wordsAdded: 10 },
        { id: 'v2', documentId: 'n1', version: 2, savedAt: at(2, 7), wordsAdded: 10 },
        { id: 'v3', documentId: 'n1', version: 3, savedAt: at(3, 23), wordsAdded: 10 },
      ],
    };
    render(<HourRhythm sessions={[note]} />);
    expect(screen.getByText('07:00')).toBeInTheDocument();
  });
});
