// SV-1 (владелец 07.12): «Сохранить как…» без захода в заметку — в меню «⋯» строки архива
// на десктопе (второе меню с форматами, note-save-as-desktop.sv1) и в листе действий строки на телефоне.
import { expect, test } from '@playwright/test';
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
