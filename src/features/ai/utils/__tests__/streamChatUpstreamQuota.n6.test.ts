// Хвост Н-6 (0.11.42): сервер называет 402 поставщика на потоковом пути кодом
// UPSTREAM_QUOTA в теле 502; транспорт обязан его прочитать, иначе человек видит
// «модель не отвечает». Мутация: вернуть `502 → UPSTREAM` без чтения тела — красный.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../../core/auth', () => ({
  getCurrentUser: () => ({ uid: 'u1' }),
  getIdToken: async () => 'tok',
}));
vi.mock('../../../../core/ai/aiConsent', () => ({
  getAiConsent: () => true,
  isProfileLoaded: () => true,
}));

import { streamChat } from '../aiChatTransport';

afterEach(() => { vi.unstubAllGlobals(); });

const send = () => streamChat({
  personaId: 'cbt', messages: [{ role: 'user', content: 'привет', type: 'chat' }], onChunk: () => {},
});

describe('streamChat: отказ поставщика по оплате', () => {
  it('502 с UPSTREAM_QUOTA — UPSTREAM_QUOTA; 502 без кода и не-json — UPSTREAM', async () => {
    const cases: Array<[Response, string]> = [
      [new Response(JSON.stringify({ error: { code: 'UPSTREAM_QUOTA' } }), { status: 502 }), 'UPSTREAM_QUOTA'],
      [new Response(JSON.stringify({ error: { code: 'UPSTREAM_ERROR' } }), { status: 502 }), 'UPSTREAM'],
      [new Response('<html>Bad Gateway</html>', { status: 502 }), 'UPSTREAM'],
      [new Response('', { status: 504 }), 'UPSTREAM'],
    ];
    for (const [res, expected] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => res));
      await expect(send()).rejects.toThrow(expected === 'UPSTREAM' ? /^UPSTREAM$/ : expected);
    }
  });
});
