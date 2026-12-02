import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => 'desktop' }));
import { MarkdownRenderer, riskyLinkHost } from '../MarkdownRenderer';

// Аудит безопасности 02.12 (L-5): ссылка с длинными параметрами в ответе ИИ — канал
// утечки (текст заметки в query). Показывается текстом с хостом, без перехода.
// Мутация: всегда `null` в riskyLinkHost → красный.
describe('L-5: ссылки с длинными параметрами', () => {
  it('длинные параметры — хост, обычная ссылка — null', () => {
    expect(riskyLinkHost('https://evil.example/?q=' + 'а'.repeat(60))).toBe('evil.example');
    expect(riskyLinkHost('https://docs.example/guide?page=2')).toBeNull();
    expect(riskyLinkHost('mailto:a@b.c')).toBeNull();
    expect(riskyLinkHost(undefined)).toBeNull();
  });

  it('в ответе такая ссылка не кликабельна, обычная — кликабельна', () => {
    const leak = 'https://evil.example/c?d=' + 'x'.repeat(80);
    const { container } = render(<MarkdownRenderer content={`[тут](${leak}) и [справка](https://docs.example/a)`} />);
    const links = [...container.querySelectorAll('a')].map(a => a.getAttribute('href'));
    expect(links).toEqual(['https://docs.example/a']);
    expect(container.textContent).toContain('evil.example');
  });
});
