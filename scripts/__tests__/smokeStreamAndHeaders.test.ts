import { describe, it, expect, vi, afterEach } from 'vitest';
import { createServer, type Server, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  apiNoTokenErrors,
  checkChatStreamRefund,
  checkHiddenAndBackupFiles,
  checkHostAndSwHeaders,
  countRawHeader,
  errorCodeFromBody,
  foreignHostRedirectErrors,
  runSmokeCheck,
  swContentTypeErrors,
} from '../post-deploy-smoke';

// S-45 (S-16): runSmokeCheck гоняется без браузера — launch падает, шаги 4–6
// (сверки по проводу) всё равно выполняются; проверяется их подключение.
vi.mock('@playwright/test', () => ({
  chromium: { launch: () => Promise.reject(new Error('no browser in unit test')) },
}));

async function serve(handler: RequestListener): Promise<{ server: Server; base: string }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

let server: Server | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (server) await new Promise((r) => server!.close(r));
  server = null;
});

// M-2: не-200 от /api/chat (403 согласия, 429 лимитов, 502/504) — не провал
// выкатки: провал поднимал откат здоровой службы. Но и не «слот возвращён».
// Фальсификация: вернуть reject на не-200 — errors не пуст, тест краснеет;
// убрать continue — печатается «✅ … слот возвращён», тест краснеет.
describe('post-deploy smoke: обрыв стрима при не-200', () => {
  it.each([
    [429, 'DAILY_LIMIT'],
    [429, ''],
    [403, 'AI_CONSENT_REQUIRED'],
    [502, 'UPSTREAM_ERROR'],
    [502, 'UPSTREAM_QUOTA'],
    [504, 'UPSTREAM_TIMEOUT'],
  ])('%i %s — внешняя причина: «не измерено», без ошибки деплоя', async (status, code) => {
    vi.stubEnv('SMOKE_JWT_SECRET', 's');
    vi.stubEnv('SMOKE_UID', 'u');
    ({ server } = await serve((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/getAIUsageStats') {
        res.end(JSON.stringify({ result: { events: [{ used: 3 }] } }));
      } else {
        res.statusCode = status;
        res.end(code ? JSON.stringify({ error: { code, message: code } }) : '<html>upstream error</html>');
      }
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const errors = await checkChatStreamRefund(base);

    expect(errors).toEqual([]);
    expect(log.mock.calls.flat().join('\n')).not.toContain('✅');
    const warned = warn.mock.calls.flat().join('\n');
    expect(warned).toContain(`не измерено: ${status} ${code || '-'}`);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it.each([
    [500, 'INTERNAL'],
    [500, 'STREAM_FAILED'],
    [404, 'NOT_FOUND'],
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHENTICATED'],
    [503, 'SERVICE_UNAVAILABLE'],
    [502, ''],
    // S-45 (S-6): «внешняя причина» — только с её кодом; 504 без кода — это
    // nginx, 403 с другим кодом — не согласие. Ослабить проверку до «любой
    // 504» / «любой 403» — эти две строки краснеют.
    [504, ''],
    [403, 'FORBIDDEN'],
  ])('%i %s — ошибка сервера: провал деплоя (errors.length === 2)', async (status, code) => {
    vi.stubEnv('SMOKE_JWT_SECRET', 's');
    vi.stubEnv('SMOKE_UID', 'u');
    ({ server } = await serve((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/getAIUsageStats') {
        res.end(JSON.stringify({ result: { events: [{ used: 3 }] } }));
      } else {
        res.statusCode = status;
        res.end(code ? JSON.stringify({ error: { code, message: code } }) : '<html>502 Bad Gateway</html>');
      }
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const errors = await checkChatStreamRefund(base);

    expect(errors).toHaveLength(2);
  });

  it('сброс сокета до заголовков — провал деплоя (errors.length === 2)', async () => {
    vi.stubEnv('SMOKE_JWT_SECRET', 's');
    vi.stubEnv('SMOKE_UID', 'u');
    ({ server } = await serve((req, res) => {
      if (req.url === '/api/getAIUsageStats') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ result: { events: [{ used: 3 }] } }));
      } else {
        req.socket.destroy();
      }
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const errors = await checkChatStreamRefund(base);

    expect(errors).toHaveLength(2);
  });

  it('код ошибки из тела sendError; не-JSON — пусто', () => {
    expect(errorCodeFromBody('{"error":{"code":"AI_CONSENT_REQUIRED"}}')).toBe('AI_CONSENT_REQUIRED');
    expect(errorCodeFromBody('<html>502</html>')).toBe('');
    expect(errorCodeFromBody('null')).toBe('');
  });
});

// SM-1 (выкатка 0.11.31 откатилась 30.11 на исправном сервере): в обычной ветке
// списание при обрыве — гонка порога (быстрый ответ перевалил 200 символов до обрыва),
// это не провал; ветка с рассуждениями остаётся строгой.
// Мутация: вернуть обычной ветке expectRefund: true — первый тест красный; сделать
// ветку с рассуждениями нестрогой — второй красный.
describe('post-deploy smoke: SM-1 — гонка порога в обычной ветке', () => {
  async function run(chargeReasoning: boolean, chargeOrdinary: boolean) {
    vi.stubEnv('SMOKE_JWT_SECRET', 's');
    vi.stubEnv('SMOKE_UID', 'u');
    let used = 3;
    ({ server } = await serve((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => { raw += c.toString(); });
      req.on('end', () => {
        if (req.url === '/api/getAIUsageStats') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ result: { events: [{ used }] } }));
          return;
        }
        const reasoning = Boolean((JSON.parse(raw) as { reasoning?: boolean }).reasoning);
        if (reasoning ? chargeReasoning : chargeOrdinary) used++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {}\n\n');
      });
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    const realTimeout = setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) =>
      realTimeout(fn, ms === 12_000 ? 0 : ms)) as unknown as typeof setTimeout);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errors = await checkChatStreamRefund(base);
    return { errors, warned: warn.mock.calls.flat().join('\n') };
  }

  it('обычный чат списал слот (гонка) — не провал, но предупреждение в журнале', async () => {
    const { errors, warned } = await run(false, true);
    expect(errors).toEqual([]);
    expect(warned).toContain('Обрыв стрима (обычный чат): слот списан');
  });

  it('чат с рассуждениями списал слот — провал выкатки', async () => {
    const { errors } = await run(true, false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('чат с рассуждениями');
  });
});

// M-9 (L-7): приёмка L-7 — чужой Host на :80 не отражается в Location, sw.js
// отдаёт ровно один content-type. fetch склеил бы дубли в «a, b», поэтому
// считаем по rawHeaders.
// Фальсификация: countRawHeader → `rawHeaders.includes(name) ? 1 : 0` или
// startsWith(origin) без «/» — краснеют тесты ниже.
describe('post-deploy smoke: чужой Host и content-type у sw.js', () => {
  it('считает дубли заголовка без учёта регистра', () => {
    expect(countRawHeader(['Content-Type', 'a', 'X', 'y', 'content-type', 'b'], 'content-type')).toBe(2);
    expect(countRawHeader(['Content-Type', 'a'], 'content-type')).toBe(1);
    expect(countRawHeader([], 'content-type')).toBe(0);
  });

  it('редирект только на канонический адрес', () => {
    const o = 'https://justwriting.ru';
    expect(foreignHostRedirectErrors(301, 'https://justwriting.ru/p', o)).toEqual([]);
    expect(foreignHostRedirectErrors(301, 'https://evil.example.com/p', o)).toHaveLength(1);
    expect(foreignHostRedirectErrors(301, 'https://justwriting.ru.evil.example.com/p', o)).toHaveLength(1);
    expect(foreignHostRedirectErrors(301, undefined, o)).toHaveLength(1);
    expect(foreignHostRedirectErrors(200, 'https://justwriting.ru/p', o)).toHaveLength(1);
  });

  it('sw.js: один content-type — ок, два или ноль — ошибка', () => {
    expect(swContentTypeErrors(200, ['Content-Type', 'text/javascript'])).toEqual([]);
    expect(swContentTypeErrors(200, ['Content-Type', 'a', 'Content-Type', 'b'])).toHaveLength(1);
    expect(swContentTypeErrors(200, [])).toHaveLength(1);
    expect(swContentTypeErrors(404, ['Content-Type', 'a'])).toHaveLength(1);
  });

  it('на проводе: исправный сервер проходит', async () => {
    let base = '';
    ({ server, base } = await serve((req, res) => {
      if (req.url === '/p') {
        res.writeHead(301, { Location: `${base}p` }).end();
      } else {
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('//');
      }
    }));
    expect(await checkHostAndSwHeaders(base, 5_000)).toEqual([]);
  });

  it('на проводе: Host в Location и двойной content-type ловятся', async () => {
    ({ server } = await serve((req, res) => {
      if (req.url === '/p') {
        res.writeHead(301, { Location: `http://${req.headers.host}/p` }).end();
      } else {
        res.setHeader('Content-Type', ['text/javascript', 'application/javascript']);
        res.end('//');
      }
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    const errors = await checkHostAndSwHeaders(base, 5_000);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('evil.example.com');
    expect(errors[1]).toContain('2 раз');
  });
});

// R5-011: 429 от общего api_limit — «не измерено», а не откат здоровой службы.
// R5-012: извне :80 с чужим Host рвут соединение — обрыв не открытый
// редиректор. Фальсификация: убрать ветку 429 или isNoResponse — краснеет.
describe('post-deploy smoke: не измерено ≠ провал', () => {
  it('401 — ок; 429 — громкое «не измерено»; прочее — провал', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(apiNoTokenErrors(401)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(apiNoTokenErrors(429)).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toContain('не измерено: 429');
    for (const s of [200, 403, 502, 503]) expect(apiNoTokenErrors(s)).toHaveLength(1);
  });

  it('на проводе: обрыв на чужом Host — предупреждение, не ошибка', async () => {
    ({ server } = await serve((req, res) => {
      if (req.url === '/p') {
        req.socket.destroy();
      } else {
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('//');
      }
    }));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/`;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await checkHostAndSwHeaders(base, 5_000)).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toContain('не измерено');
  });

  it('на проводе: отказ в соединении на :80 — по-прежнему провал', async () => {
    // Порт без слушателя: ECONNREFUSED — это не «ответа нет», это «:80 лежит».
    ({ server } = await serve(() => {}));
    const port = (server!.address() as AddressInfo).port;
    await new Promise((r) => server!.close(r));
    server = null;
    const errors = await checkHostAndSwHeaders(`http://127.0.0.1:${port}/`, 5_000);
    expect(errors[0]).toContain('с чужим Host');
  });
});

// S-16 (R6Q-011): живая проверка запрета скрытых файлов и резервных копий
describe('post-deploy smoke: запрет .prev и .env (R6Q-011)', () => {
  it('исправный сервер возвращает 404 на /index.html.prev и 404/403 на /.env → 0 ошибок', async () => {
    let base = '';
    ({ server, base } = await serve((req, res) => {
      res.writeHead(404).end('Not Found');
    }));
    expect(await checkHiddenAndBackupFiles(base, 5_000)).toEqual([]);
  });

  it('сервер, отдающий 200 на /index.html.prev → 1 ошибка', async () => {
    let base = '';
    ({ server, base } = await serve((req, res) => {
      if (req.url === '/index.html.prev') {
        res.writeHead(200).end('old html');
      } else {
        res.writeHead(404).end('Not Found');
      }
    }));
    const errors = await checkHiddenAndBackupFiles(base, 5_000);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('/index.html.prev вернул HTTP 200 вместо 404');
  });

  it('сервер, отдающий 200 на /.env → 1 ошибка', async () => {
    let base = '';
    ({ server, base } = await serve((req, res) => {
      if (req.url === '/.env') {
        res.writeHead(200).end('SECRET=foo');
      } else {
        res.writeHead(404).end('Not Found');
      }
    }));
    const errors = await checkHiddenAndBackupFiles(base, 5_000);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('/.env вернул HTTP 200');
  });

  // S-45 (S-16): убрать вызов checkHiddenAndBackupFiles из runSmokeCheck — краснеет.
  it('runSmokeCheck wires checkHiddenAndBackupFiles: 200 on /index.html.prev fails the whole check', async () => {
    let base = '';
    ({ server, base } = await serve((req, res) => {
      if (req.url === '/index.html.prev') {
        res.writeHead(200).end('old html');
      } else {
        res.writeHead(404).end('Not Found');
      }
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await runSmokeCheck({ baseUrl: base, timeoutMs: 5_000 });

    expect(result.success).toBe(false);
    expect(result.errors.some(e => e.includes('/index.html.prev вернул HTTP 200 вместо 404'))).toBe(true);
  });
});

