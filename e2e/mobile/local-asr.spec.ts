// local_asr (30.12): диктовка распознаётся на устройстве (tinyasr), а не в
// облаке браузера. Живой движок, без заглушки: Chrome подаёт в микрофон
// синтетическую фразу (macOS `say`, голос Milena, выдуманный текст) из
// e2e/fixtures/asr-ru-park.wav. Web Speech на странице убран — если флаг или
// выбор движка сломан, кнопки диктовки нет, и тест красный. Страница идёт под
// CSP прода (scripts/stand/proxy.mjs берёт её из deploy/nginx.conf): wasm
// компилируется только в воркере из /assets/.
//
// Мутации: флаг не доходит до useSpeechInput → нет кнопки; wasm на странице, а
// не в воркере → CSP рвёт компиляцию, текста нет; ИИ-пунктуация на локальной
// записи → в заглушке ИИ появляется вызов (проверка `aiCalls`).
import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { grantLocalAsrFlag, revokeLocalAsrFlag, shot, signInMobile, startDictation, zenOff } from './harness';

const WAV = resolve(import.meta.dirname, '..', 'fixtures', 'asr-ru-park.wav');

test.use({
  viewport: { width: 360, height: 640 },
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`],
  },
  permissions: ['microphone'],
});

test.beforeAll(() => grantLocalAsrFlag());
test.afterAll(() => revokeLocalAsrFlag());

test('диктовка на устройстве: живая модель, CSP прода, текст в заметке, без ИИ', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'фейковый микрофон из файла есть только у Chromium');
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
  const aiCalls: string[] = [];
  page.on('request', r => { if (r.url().includes('/api/ai')) aiCalls.push(r.url()); });
  await zenOff(page);
  await signInMobile(page, 'local-asr');

  const nav = await page.goto('/');
  expect(nav?.headers()['content-security-policy'], 'стенд без CSP прода — проверка wasm ничего не доказала').toContain("script-src 'self'");
  const editor = page.locator('textarea').first();
  await editor.waitFor({ state: 'visible', timeout: 30_000 });
  await editor.click();
  await editor.fill('Начало.');

  const notice = await startDictation(page);
  // Лист перед записью — про устройство, а не про службу браузера (Google, Apple).
  expect(notice).toMatch(/на этом устройстве/);
  expect(notice).not.toMatch(/Google|Apple/);
  const row = page.locator('[data-write-toolbar] [data-dictation-row]');
  await expect(row, 'запись не началась').toBeVisible({ timeout: 20_000 });
  // Модель 33 МБ качается при первой записи; живой текст — после неё.
  // Ряд показывает хвост или последние слова: фраза в файле идёт по кругу.
  await expect(row).toContainText(/парк|утром|сегодня/i, { timeout: 120_000 });
  await shot(page, 'local-asr-live-360');

  await row.getByRole('button', { name: /Остановить диктовку/ }).click();
  await expect.poll(async () => await editor.inputValue(), { timeout: 30_000 }).toMatch(/^Начало\. .*парк/is);
  expect(aiCalls, 'локальная запись ушла к ИИ').toEqual([]);
  // Модель осталась в кэше браузера: вторая запись не качает её снова.
  expect(await page.evaluate(async () => (await caches.keys()).filter(k => k.startsWith('asr-')))).toEqual(['asr-c2e03f2']);
});
