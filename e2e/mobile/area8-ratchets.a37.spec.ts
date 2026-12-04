// Аудит 03.12-3 Н-8: храповики к пяти мобильным правкам 0.11.36 (там были только vitest).
// Мутации (каждая → красный свой шаг):
//  09869c16 — убрать «Историю моей жизни» из MobileMeScreen → тест 1;
//  9205e87b — строка «Сейф» без значения у включённого сейфа (условие vaultEnabled) → тест 1;
//  b642c961 — снять marginBottom листа в ModalShell → тест 2; снять paddingBottom дзена → тест 3;
//  c332994a — вернуть кнопке «Показать неразобранные» прежний класс без min-h-11 → тест 2;
//  c51f0b88 — убрать usePanelHistory из MobileFocusScreen → тест 3.
// Клавиатура iPhone ложится поверх вьюпорта (innerHeight прежний, visualViewport ниже) —
// сжатие вьюпорта, как в MC-2, этого не воспроизводит, поэтому visualViewport подменяется.
import { expect, test, type Page } from '@playwright/test';
import { grantAiConsent, saveNoteMobile, shot, signInMobile, unlockVaultIfAsked, waitForQuietDialogs, zenOff } from './harness';

test.use({ viewport: { width: 390, height: 844 } });

const KB = 300;

/** visualViewport с управляемой «клавиатурой поверх»: window.__kb(h). */
async function fakeOverlayKeyboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const vv = new EventTarget();
    let kb = 0;
    Object.defineProperties(vv, {
      height: { get: () => window.innerHeight - kb },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => 0 },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => window.scrollY },
      pageLeft: { get: () => window.scrollX },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    (window as unknown as { __kb: (h: number) => void }).__kb = (h: number) => { kb = h; vv.dispatchEvent(new Event('resize')); };
  });
}

const keyboardUp = (page: Page, h = KB) => page.evaluate(v => (window as unknown as { __kb: (h: number) => void }).__kb(v), h);

test('«Я»: «История моей жизни» есть, строка «Сейф» у включённого сейфа — «разблокирован»', async ({ page }) => {
  await zenOff(page);
  await signInMobile(page, 'a37-me');
  await page.goto('/me');
  await waitForQuietDialogs(page, 20_000);
  await expect(page.getByRole('button', { name: /История моей жизни/ }), 'раздела «История моей жизни» на «Я» нет').toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('разблокирован', { exact: true }), 'строка «Сейф» без состояния').toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('не включён', { exact: true })).toHaveCount(0);
  await shot(page, 'a37-me-390');
});

test('лист над клавиатурой поверх экрана; «Показать неразобранные» — цель ≥ 44 px', async ({ page }) => {
  await zenOff(page);
  await fakeOverlayKeyboard(page);
  const account = await signInMobile(page, 'a37-sheet');
  await saveNoteMobile(page, 'Заметка для листа над клавиатурой. Раз два три.', 'a37');

  await page.goto('/archive');
  await unlockVaultIfAsked(page, account.password);
  await page.getByRole('button', { name: 'Действия с заметкой' }).first().click();
  await page.getByRole('button', { name: /^Изменить название$/ }).click();
  const sheet = page.getByRole('dialog', { name: /Изменить название/ });
  await expect(sheet).toBeVisible({ timeout: 10_000 });
  await sheet.getByRole('textbox').focus();
  await keyboardUp(page);
  const save = sheet.getByRole('button', { name: /^Сохранить$/ });
  const inner = await page.evaluate(() => window.innerHeight);
  await expect.poll(async () => { const b = await save.boundingBox(); return b ? b.y + b.height : inner; },
    { timeout: 5_000, message: '«Сохранить» листа под клавиатурой' }).toBeLessThanOrEqual(inner - KB + 1);
  await shot(page, 'a37-sheet-keyboard-390');
  await keyboardUp(page, 0);
  await sheet.getByRole('button', { name: /^(Отмена|Закрыть)$/ }).first().click();

  grantAiConsent(account.uid);
  await page.reload();
  await unlockVaultIfAsked(page, account.password);
  await page.goto('/ai');
  const unanalysed = page.getByTestId('ai-coverage-unanalysed');
  await expect(unanalysed, 'строки «неразобранные» нет при неразобранной заметке').toBeVisible({ timeout: 30_000 });
  const h = (await unanalysed.boundingBox())?.height ?? 0;
  expect(h, `высота «Показать неразобранные»: ${h}`).toBeGreaterThanOrEqual(44);
});

test('дзен телефона: текст над клавиатурой, «назад» закрывает дзен и остаётся на письме', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'жест в дзен — касание через CDP, есть только в Chromium');
  await fakeOverlayKeyboard(page);
  await signInMobile(page, 'a37-zen');
  await page.goto('/me');
  await waitForQuietDialogs(page, 20_000);
  await page.goto('/');
  const editor = page.locator('textarea').first();
  await editor.waitFor({ state: 'visible', timeout: 30_000 });
  await editor.click();
  await editor.pressSequentially('раз два три', { delay: 8 });

  // Дзен открывается жестом вниз по полю в самом верху текста (MobileWriteScreen).
  const box = (await editor.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + 40;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 80 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 160 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  const zen = page.locator('div.fixed.inset-0 > textarea');
  await expect(zen, 'жест не открыл дзен').toBeVisible({ timeout: 10_000 });
  await zen.focus();
  await keyboardUp(page);
  await expect.poll(() => zen.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom)), { timeout: 5_000, message: 'нижние строки дзена под клавиатурой' })
    .toBeGreaterThanOrEqual(KB);
  await keyboardUp(page, 0);
  await shot(page, 'a37-zen-390');

  await page.goBack();
  await expect(zen, '«назад» не закрыл дзен').toBeHidden({ timeout: 10_000 });
  expect(new URL(page.url()).pathname, '«назад» увёл со страницы письма').toBe('/');
});
