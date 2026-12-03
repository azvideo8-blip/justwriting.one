// Аудит 03.12 обл. 7 (подозрение 1): resetSession не менял draftNonce, а
// resetSessionMetadata менял — запоздалая вставка диктовки после сохранения новой
// заметки считала следующую пустую «той же». Мутация: вернуть META_DEFAULTS без
// нового draftNonce — красный.
import { describe, it, expect } from 'vitest';
import { useSessionMetaStore } from '../useSessionMetaStore';
import { resetSession } from '../storeActions';

describe('сброс сессии — новый идентификатор черновика', () => {
  it('после resetSession draftNonce другой', () => {
    const before = useSessionMetaStore.getState().draftNonce;
    resetSession();
    expect(useSessionMetaStore.getState().draftNonce).not.toBe(before);
  });
});
