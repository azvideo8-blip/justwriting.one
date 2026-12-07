// Аудит 06.12 П-2: useLifeLog сверял только владельца — поздний ответ загрузки при
// открытии ложился поверх перечитки после сохранения (заметка пропадала из журнала).
// Мутация: снять проверку номера запроса (`isLatest`) — оба красные.
import 'fake-indexeddb/auto';
import { createElement as h, type ReactNode } from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { subDays } from 'date-fns';
import { getLocalDb, clearAllLocalStores } from '../../../../core/storage/localDb';
import { LocalDocumentService } from '../../../../core/services/LocalDocumentService';
import { LocalVersionService } from '../../../../core/services/LocalVersionService';
import { emitDomainEvent } from '../../../../core/events/domainEvents';
import { LanguageProvider } from '../../../../shared/i18n';
import { useLifeLog } from '../useLifeLog';

const UID = 'guest_lifelog_late_d06';
const wrapper = ({ children }: { children: ReactNode }) => h(LanguageProvider, null, children);

async function seedNote(title: string, at: Date) {
  const docId = await LocalDocumentService.createDocument(UID, { title, tags: [] });
  await LocalVersionService.addVersion(UID, docId, {
    content: title, previousContent: '', wordCount: 1, duration: 60, wpm: 1,
    versionNumber: 1, sessionStartedAt: at, savedAt: at,
  });
  const db = await getLocalDb(UID);
  const doc = await db.get('documents', docId);
  await db.put('documents', { ...doc!, sessionsCount: 1, firstSessionAt: at.getTime(), lastSessionAt: at.getTime() });
}

function gate() {
  let open!: () => void;
  const p = new Promise<void>(r => { open = r; });
  return { p, open };
}

async function raceWith(target: 'sittings' | 'docs') {
  await seedNote('OLD', subDays(new Date(), 1));
  const g = gate();
  let calls = 0;
  if (target === 'sittings') {
    const real = LocalVersionService.getAllDocumentSittings.bind(LocalVersionService);
    vi.spyOn(LocalVersionService, 'getAllDocumentSittings').mockImplementation(async (uid) => {
      const n = ++calls;
      const res = await real(uid);           // читает БД сейчас (до сохранения)
      if (n === 1) await g.p;                // а отвечает позже
      return res;
    });
  } else {
    const real = LocalDocumentService.getDocumentsByOwner.bind(LocalDocumentService);
    vi.spyOn(LocalDocumentService, 'getDocumentsByOwner').mockImplementation(async (uid) => {
      const n = ++calls;
      const res = await real(uid);
      if (n === 1) await g.p;
      return res;
    });
  }
  const log = renderHook(() => useLifeLog(UID, true), { wrapper });
  await waitFor(() => expect(calls).toBe(1));
  // Пока загрузка при открытии висит — сохранение новой заметки и весть о нём.
  await seedNote('NEW', new Date());
  act(() => emitDomainEvent({ type: 'note.saved', userId: UID }));
  await waitFor(() => expect(log.result.current.sessionGroups.flatMap(g => g.sessions).map(s => s.title).sort()).toEqual(['NEW', 'OLD']));
  // Поздний ответ первой загрузки.
  await act(async () => { g.open(); await new Promise(r => setTimeout(r, 50)); });
  const titles = log.result.current.sessionGroups.flatMap(g => g.sessions).map(s => s.title).sort();
  log.unmount();
  return titles;
}

describe('useLifeLog: поздний ответ загрузки не затирает перечитку', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); vi.restoreAllMocks(); });

  it('задержано чтение подходов', async () => {
    expect(await raceWith('sittings')).toEqual(['NEW', 'OLD']);
  });

  it('задержано чтение заметок', async () => {
    expect(await raceWith('docs')).toEqual(['NEW', 'OLD']);
  });
});
