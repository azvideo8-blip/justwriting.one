// SV-1 (владелец 07.12): десктоп — «Сохранить как…» в меню «⋯» строки архива.
// Устройство задаётся на уровне файла: внутри describe Playwright его не принимает.
import { expect, test, devices } from '@playwright/test';
import { openVaultFromBanner, shot, signInMobile, zenOff } from './harness';

test.use({ ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } });

test('меню «⋯» строки — «Сохранить как…» → Markdown скачивает файл', async ({ page }) => {
  await zenOff(page);
  const account = await signInMobile(page, 'sv1-desk');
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
  // Сейф после перехода открывается сам (ключ устройства) и перечитывает архив целиком —
  // строки пересоздаются, и открытое к тому моменту меню «⋯» пропадает (CI 48242504722).
  await openVaultFromBanner(page, account.password);
  await expect(page.getByText('Сохранение десктоп').first()).toBeVisible({ timeout: 20_000 });
  // Подтяжка после перехода перерисовывает список посреди клика; меню не должно от этого
  // закрываться (CI 49075400782 — закрывалось на любую прокрутку окна). Сеть не ждём.
  await page.getByRole('button', { name: 'Действия с заметкой' }).first().click();
  await page.getByRole('menu', { name: 'Действия с заметкой' }).getByRole('menuitem', { name: /Сохранить как/ }).click();
  const formats = page.getByRole('menu', { name: /Сохранить как/ });
  await expect(formats.getByRole('menuitem', { name: /PDF/ })).toBeVisible();
  await shot(page, 'sv1-desktop-save-as-1440');
  const download = page.waitForEvent('download');
  await formats.getByRole('menuitem', { name: /Markdown/ }).click();
  expect((await download).suggestedFilename()).toMatch(/\.md$/);
});
