// SV-1 (владелец 07.12): «Сохранить как…» без захода в заметку — в меню «⋯» строки архива
// на десктопе (второе меню с форматами) и в листе действий строки на телефоне.
import { expect, test, devices } from '@playwright/test';
import { saveNoteMobile, shot, signInMobile, zenOff } from './harness';

test.describe('SV-1: телефон', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('лист действий строки списка — «Сохранить как…» с форматами', async ({ page }) => {
    await zenOff(page);
    await signInMobile(page, 'sv1-phone');
    await saveNoteMobile(page, 'Синтетика для сохранения с телефона.', 'Сохранение телефон');
    await page.goto('/archive');
    await expect(page.getByText('Сохранение телефон').first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /Действия с заметкой/ }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Действия с заметкой' });
    await sheet.getByRole('button', { name: /Сохранить как/ }).click();
    await expect(sheet.getByRole('button', { name: /Markdown/ })).toBeVisible();
    await shot(page, 'sv1-phone-save-as-360');
  });
});

test.describe('SV-1: десктоп', () => {
  test.use({ ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } });

  test('меню «⋯» строки — «Сохранить как…» → Markdown скачивает файл', async ({ page }) => {
    await zenOff(page);
    await signInMobile(page, 'sv1-desk');
    await page.goto('/');
    const editor = page.locator('textarea').first();
    await editor.waitFor({ state: 'visible', timeout: 30_000 });
    await editor.fill('Синтетика для сохранения с десктопа.');
    await page.keyboard.press('Control+s');
    const finish = page.getByRole('dialog').last();
    const titleInput = finish.getByLabel(/Название/).first();
    if (await titleInput.isVisible().catch(() => false)) await titleInput.fill('Сохранение десктоп');
    await finish.getByRole('button', { name: /^Сохранить$/ }).click();
    await expect(page.locator('[aria-labelledby="finish-modal-title"]')).toBeHidden({ timeout: 20_000 });

    await page.goto('/archive');
    await expect(page.getByText('Сохранение десктоп').first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Действия с заметкой' }).first().click();
    await page.getByRole('menu', { name: 'Действия с заметкой' }).getByRole('menuitem', { name: /Сохранить как/ }).click();
    const formats = page.getByRole('menu', { name: /Сохранить как/ });
    await expect(formats.getByRole('menuitem', { name: /PDF/ })).toBeVisible();
    await shot(page, 'sv1-desktop-save-as-1440');
    const download = page.waitForEvent('download');
    await formats.getByRole('menuitem', { name: /Markdown/ }).click();
    expect((await download).suggestedFilename()).toMatch(/\.md$/);
  });
});
