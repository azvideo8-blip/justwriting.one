import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../../../shared/hooks/useLayoutMode', () => ({ useLayoutMode: () => 'desktop' }));
import { MarkdownRenderer, riskyLinkHost } from '../MarkdownRenderer';

// Аудит безопасности 02.12 (L-5): ссылка с длинными параметрами в ответе ИИ — канал
// утечки (текст заметки в query, пути, поддомене). Показывается текстом с хостом.
// Мутация: всегда `null` в riskyLinkHost → красный.
describe('L-5: ссылки с длинными параметрами', () => {
  it('длинные параметры — хост, обычная ссылка — null', () => {
    expect(riskyLinkHost('https://evil.example/?q=' + 'а'.repeat(60))).toBe('evil.example');
    expect(riskyLinkHost('https://docs.example/guide?page=2')).toBeNull();
    expect(riskyLinkHost('mailto:a@b.c')).toBeNull();
    expect(riskyLinkHost('mailto:a@b.c?body=' + 'd'.repeat(30))).toBe('mailto');
    expect(riskyLinkHost(undefined)).toBeNull();
    // Ревью: текст в пути и в поддомене, ссылка без протокола — тоже риск.
    expect(riskyLinkHost('https://evil.example/' + 'b'.repeat(80))).toBe('evil.example');
    expect(riskyLinkHost('https://' + 'c'.repeat(50) + '.evil.example/')).not.toBeNull();
    expect(riskyLinkHost('//evil.example/x')).not.toBeNull();
    expect(riskyLinkHost('https://docs.example/a/b')).toBeNull();
  });

  it('в ответе такая ссылка не кликабельна, обычная — кликабельна', () => {
    const leak = 'https://evil.example/c?d=' + 'x'.repeat(80);
    const { container } = render(<MarkdownRenderer content={`[тут](${leak}) и [справка](https://docs.example/a)`} />);
    const links = [...container.querySelectorAll('a')].map(a => a.getAttribute('href'));
    expect(links).toEqual(['https://docs.example/a']);
    expect(container.textContent).toContain('evil.example');
  });
});
