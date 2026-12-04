// MV-8: с флагом note_morph заметка открывается из списка переездом заголовка
// (или кроссфейдом), а не въездом снизу; знак возврата — «‹». После открытия и
// закрытия (кнопкой и системным «назад») на странице не остаётся ни атрибута
// перехода, ни имён. Флаг — строкой в feature_flags стенда (аккаунт — admin).
// Мутация: вернуть въезд снизу и «▾» (arrival 'slide' при флаге) — красный.
import { expect, test, type Page } from '@playwright/test';
import { grantNoteMorphFlag, openVaultFromBanner, revokeNoteMorphFlag, signInMobile, zenOff } from './harness';

test.use({ viewport: { width: 390, height: 844 } });

test.afterEach(() => {
  revokeNoteMorphFlag();
});

async function saveNote(page: Page, text: string, title: string): Promise<void> {
  await page.goto('/');
  const editor = page.locator('textarea').first();
  await editor.waitFor({ state: 'visible', timeout: 30_000 });
  await editor.fill(text);
  await page.locator('[data-write-toolbar]').getByRole('button', { name: /^Сохранить$/ }).click();
  const finish = page.getByRole('dialog').last();
  await expect(finish).toBeVisible({ timeout: 15_000 });
  const titleInput = finish.getByLabel(/Название/).first();
  if (await titleInput.isVisible().catch(() => false)) await titleInput.fill(title);
  await finish.getByRole('button', { name: /^Сохранить$/ }).click();
  await expect(page.locator('[aria-labelledby="finish-modal-title"]'), 'окно завершения не закрылось — сохранение не дошло')
    .toBeHidden({ timeout: 20_000 });
}

/** Наибольший сдвиг читалки по y за ~0,8 с после старта — по кадрам. */
async function watchReaderShift(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __readerShift: number };
    w.__readerShift = 0;
    const t0 = performance.now();
    const tick = () => {
      const r = document.querySelector('[data-testid="note-reader"]');
      if (r) w.__readerShift = Math.max(w.__readerShift, Math.abs(new DOMMatrix(getComputedStyle(r).transform).m42));
      if (performance.now() - t0 < 800) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const leftovers = (page: Page) => page.evaluate(() => ({
  attr: document.documentElement.hasAttribute('data-note-vt'),
  names: [...document.querySelectorAll<HTMLElement>('*')].filter(el => el.style.viewTransitionName).length,
}));

test('MV-8: заметка открывается без въезда снизу, «‹ Заметки», после — ни атрибута, ни имён', async ({ page }) => {
  await zenOff(page);
  const account = await signInMobile(page, 'mv8-morph');
  grantNoteMorphFlag();
  const title = 'Переезд заголовка';
  await saveNote(page, 'Синтетическая заметка про переезд заголовка.', title);

  await page.goto('/archive');
  await openVaultFromBanner(page, account.password);
  const row = page.getByText(title).first();
  await expect(row, 'заметка не появилась в архиве').toBeVisible({ timeout: 20_000 });

  await watchReaderShift(page);
  await row.click();
  const reader = page.getByRole('dialog', { name: title }).first();
  await expect(reader, 'тап по строке не открыл читалку').toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => (window as unknown as { __readerShift: number }).__readerShift), 'читалка въезжала снизу').toBe(0);

  const back = reader.getByRole('button', { name: /Заметки/ });
  await expect(back, 'знак возврата не «‹»').toHaveText(/^‹/);
  await back.click();
  await expect(reader, '«‹ Заметки» не закрыла читалку').toBeHidden({ timeout: 15_000 });
  await expect(row, 'список не вернулся').toBeVisible({ timeout: 15_000 });
  await expect.poll(() => leftovers(page), { timeout: 5_000 }).toEqual({ attr: false, names: 0 });

  await row.click();
  await expect(reader).toBeVisible({ timeout: 15_000 });
  await page.goBack();
  await expect(reader, 'системное «назад» не закрыло читалку').toBeHidden({ timeout: 15_000 });
  await expect.poll(() => leftovers(page), { timeout: 5_000 }).toEqual({ attr: false, names: 0 });
});
