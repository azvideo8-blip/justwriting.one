import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { NoteRow } from '../NoteRow';
import type { ArchiveSession } from '../../types';

// MV-4b: сейф открыли — заголовки бывших запертых строк проявляются каскадом.
// Мутация: анимировать любую строку (убрать `wasLocked.current &&` в useVaultReveal) →
// строка, которая запертой не была, тоже проявляется → второй красный.
vi.mock('../../../../shared/i18n', () => ({
  useLanguage: () => ({ t: (k: string) => k, tp: (k: string) => k, language: 'ru' }),
}));
vi.mock('../../../../shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../app/useAuthStatus', () => ({ useAuthStatus: () => ({ profile: null, user: null }) }));

const t = (k: string) => k;
const base: ArchiveSession = {
  id: 'doc_1', userId: 'u1', content: 'Текст заметки.', duration: 300, wordCount: 2, sessionWordsAdded: 2,
  sittings: [], charCount: 14, wpm: 6, title: 'Гончарный круг', tags: [],
  createdAt: new Date(2025, 8, 1, 9, 5), sessionStartTime: new Date(2025, 8, 1, 9, 5).getTime(), _isLocal: true,
};
const row = (session: ArchiveSession) => <NoteRow session={session} onOpen={vi.fn()} t={t} language="ru" userId="u1" />;

const animate = vi.fn();
let reduce = false;
let top = 0;

describe('MV-4b: заголовки бывших запертых строк', () => {
  beforeEach(() => {
    animate.mockClear();
    reduce = false;
    top = 0;
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: HTMLElement, ...args: unknown[]) {
      animate(this, ...args);
    };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON() {} }));
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('была заперта → открылась: заголовок проявляется, задержка — по месту на экране', () => {
    top = 200; // третий слот по 90 px → 2 × 40 мс
    const { rerender, getByText } = render(row({ ...base, _locked: true, title: '', content: '' }));
    expect(animate).not.toHaveBeenCalled();
    rerender(row(base));
    expect(animate).toHaveBeenCalledTimes(1);
    const [el, keyframes, options] = animate.mock.calls[0] as [HTMLElement, unknown, { duration: number; delay: number }];
    expect(el).toBe(getByText('Гончарный круг'));
    expect(keyframes).toEqual({ opacity: [0, 1] });
    expect(options).toMatchObject({ duration: 240, delay: 80 });
  });

  it('не была заперта — не анимируется, что бы в ней ни менялось', () => {
    const { rerender } = render(row(base));
    rerender(row({ ...base, title: 'Другое название' }));
    expect(animate).not.toHaveBeenCalled();
  });

  it('ниже восьмого слота и при «уменьшить движение» заголовок встаёт сразу', () => {
    top = 8 * 90;
    const far = render(row({ ...base, _locked: true }));
    far.rerender(row(base));
    expect(animate).not.toHaveBeenCalled();
    far.unmount();

    top = 0;
    reduce = true;
    const calm = render(row({ ...base, _locked: true }));
    calm.rerender(row(base));
    expect(animate).not.toHaveBeenCalled();
  });
});
