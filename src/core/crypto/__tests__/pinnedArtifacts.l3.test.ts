import { describe, it, expect } from 'vitest';
import { deriveAuthSecret } from '../../auth/authSecret';
import { unwrapDataKeyWithPassword, decryptContent } from '../encrypt';

// Аудит безопасности 02.12 (L-3): тесты шифра шли по кругу на случайном ключе —
// правка соли, итераций, префикса секрета входа или раскладки IV запирала всех,
// а тесты оставались зелёными (класс «смена формата запирает данные», CLAUDE.md §5).
// Здесь — артефакты, выпущенные кодом 0.11.34 на синтетике: новый код обязан их
// открыть. Менять константы нельзя — только добавлять новые артефакты рядом.
// Мутация: сменить префикс `justwriting-auth|`, итерации PBKDF2 или длину IV — красный.
const PASSWORD = 'Синтетика-пароль-2026';
const SALT = new Uint8Array(16).map((_, i) => (i * 11 + 5) & 0xff);
const PINNED = {
  auth: '25471013ae1f66257ccb74bf2d65b988b4acad29f82afb1f5af476d895639a81', // gitleaks:allow — синтетика, не секрет
  wrapped600: 'k/QHc7PiN35Qvvj3c9lqFvZ8jEM49jZsp7ixqhCNdbEKHyq6f3RNYg==', // gitleaks:allow — синтетика, не секрет
  wrapped300: 'Svhiv1NlFGY9ooUQk0QOKGUpkhjY6TWwHqfmMPFinrY/mjURR9bEgw==', // gitleaks:allow — синтетика, не секрет
  cipher: 'bxrN3mUA+Dpr8PBMZ2Epnz2hyFOTb+PF04TZRGOKq1PoOVmsAcpLNocAt4imFkhsXdc1m/Y9q6EtZ2ZLK/FiQG9P+8tLKt9akQE7KSMR3lB3oZNLII4W5K+76sto5xjkHYMmWGaffhndA+7A+ukvZAn/DqDWKCU=', // gitleaks:allow — синтетика, не секрет
};
const TEXT = 'Синтетическая заметка для закреплённого вектора.';

describe('L-3: артефакты прежнего кода открываются', () => {
  it('секрет входа из пароля и почты — тот же', async () => {
    expect(await deriveAuthSecret(PASSWORD, 'pinned@example.com')).toBe(PINNED.auth);
  });

  it('сейф на 600k итераций открывается, текст расшифровывается', async () => {
    const { dataKey, usedLegacyIterations } = await unwrapDataKeyWithPassword(PINNED.wrapped600, PASSWORD, SALT, undefined, undefined, 600_000);
    expect(usedLegacyIterations).toBe(false);
    expect(await decryptContent(PINNED.cipher, dataKey)).toBe(TEXT);
  }, 60_000);

  it('старый сейф на 300k итераций открывается и называется старым', async () => {
    const { dataKey, usedLegacyIterations } = await unwrapDataKeyWithPassword(PINNED.wrapped300, PASSWORD, SALT, undefined, undefined, 300_000);
    expect(usedLegacyIterations).toBe(true);
    expect(await decryptContent(PINNED.cipher, dataKey)).toBe(TEXT);
  }, 60_000);
});
