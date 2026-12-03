// Мутация: вернуть порог {20,} в scrubMessage — красный.
// Аудит 2026-12-03, область 6, Н-1. Тот же класс, что N1-2 (дейлик 01.11 Н-4),
// но второй вход: N1-2 закрыл ЗНАЧЕНИЯ контекста (`redactValue`), а саму ошибку
// первым аргументом `reportError` режет только `scrubMessage` (кавычки ≥ 20 знаков).
// Путь: LocalStoreSyncService.ts:1059/1070 JSON.parse расшифрованного диалога →
// :1080 `throw e` → uploadDialogue (:1645) → цикл :2022 → catch :2142
// `reportError(err, …)` → describeError: кириллица → null → addError(message) →
// scrubMessage оставляет фрагмент короче 20 знаков.
import { describe, it, expect, beforeEach } from 'vitest';
import { useActivityLogStore } from '../useActivityLogStore';
import { reportError } from '../../errors/reportError';

const KEY = 'activity_log_v1';
const MARKER = 'Маркерщ А6, день 4, плохо'; // синтетика

function syntaxErrorOn(text: string): Error {
  try { JSON.parse(text); } catch (e) { return e as Error; }
  throw new Error('JSON.parse не бросил');
}

beforeEach(() => {
  localStorage.clear();
  useActivityLogStore.setState({ entries: [], panelOpen: false });
});

describe('А6-Н1: фрагмент расшифрованного текста в СООБЩЕНИИ ошибки', () => {
  it('контроль: движок вшивает фрагмент в сообщение', () => {
    expect(syntaxErrorOn(MARKER).message).toContain('Маркерщ');
  });

  it('reportError(SyntaxError) как в LocalStoreSyncService.ts:2142 — фрагмента нет в журнале на устройстве', () => {
    reportError(syntaxErrorOn(MARKER), { action: 'LocalStoreSyncService_item', store: 'aiDialogues', key: 'k_a6' });
    expect(localStorage.getItem(KEY) ?? '').not.toContain('Маркерщ');
  });

  it('короткое имя целиком («Маша» — 4 знака) тоже не остаётся', () => {
    reportError(syntaxErrorOn('Машаа'), { action: 'maybeDecrypt_arrayField', field: 'tags' });
    expect(localStorage.getItem(KEY) ?? '').not.toContain('Машаа');
  });
});
