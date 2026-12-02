// UX-2: на телефоне поле ввода не мельче 16 px (iPhone приближает страницу при фокусе).
// Поле поиска заметки для вложения было 14 px (text-sm) — теперь его выравнивает
// общее правило index.css для pointer: coarse.
import { expect, test } from '@playwright/test';
import { signInMobile } from './harness';

test.use({ viewport: { width: 390, height: 844 } });

test('UX-2: поле поиска в окне «Прикрепить заметку» — от 16 px', async ({ page }) => {
  await signInMobile(page, 'ux2-font');
  await page.goto('/ai');
  await page.getByRole('button', { name: /^Прикрепить$/ }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: /Прикрепить заметку/ }).click();
  const search = page.getByRole('textbox', { name: /Поиск|Найти|Search/i }).last();
  await expect(search).toBeVisible({ timeout: 10_000 });
  const px = await search.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(px, `шрифт поля поиска ${px}px — iPhone приблизит экран`).toBeGreaterThanOrEqual(16);
});
