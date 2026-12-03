// Владелец 03.12: микрофон в поле разговора с ИИ. Лист «Голосовой ввод» перед первой
// записью, «Записать» стартует, сказанное дописывается к набранному; капсула поля
// остаётся в одну строку (SA-4: ≤ 56 px).
import { expect, test } from '@playwright/test';
import { DICTATION_ENGINE, emitSpeech, grantAiConsent, shot, signInMobile, speechCounters, unlockVaultIfAsked } from './harness';

test.use({ viewport: { width: 390, height: 844 } });

test('диктовка в разговоре с ИИ: лист, запись, текст в поле', async ({ page }) => {
  await page.addInitScript(DICTATION_ENGINE);
  const acc = await signInMobile(page, 'ai-dictation');
  grantAiConsent(acc.uid);
  await page.reload();
  await unlockVaultIfAsked(page, acc.password);
  await page.goto('/ai');
  const composer = page.getByTestId('ai-composer-input');
  await composer.waitFor({ state: 'visible', timeout: 30_000 });
  const capsule = await composer.evaluate(el => Math.round(el.closest('.rounded-2xl')!.getBoundingClientRect().height));
  expect(capsule, `пустой композер с микрофоном ${capsule} px`).toBeLessThanOrEqual(56);

  await composer.fill('Вопрос про сон');
  const mic = page.getByTestId('ai-dictation-mic');
  await mic.click();
  const sheet = page.getByRole('dialog').filter({ hasText: /Голосовой ввод/ });
  await expect(sheet).toBeVisible({ timeout: 5_000 });
  // В чате пунктуации нет — лист не обещает «только ради знаков препинания».
  await expect(sheet).toContainText(/только когда ты нажмёшь «Отправить»/);
  await expect(sheet).not.toContainText(/знаков препинания/);
  await sheet.getByRole('button', { name: /^Записать$/ }).click();
  await expect.poll(async () => (await speechCounters(page)).starts, { timeout: 5_000 }).toBe(1);

  await expect.poll(() => emitSpeech(page, 'result', { items: [{ text: 'и ещё про утро', final: true }] })).toBe('ok');
  await expect(page.getByTestId('ai-dictation-live')).toContainText('и ещё про утро');
  await shot(page, 'ai-dictation-live-390');
  await mic.click();
  await expect(composer).toHaveValue('Вопрос про сон и ещё про утро', { timeout: 5_000 });
});
