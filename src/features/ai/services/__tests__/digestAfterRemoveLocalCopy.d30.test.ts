// Ревью 0.11.31 (гипотеза): «убрать локальную копию» больше не чистит общие разборы, и
// обзор месяца остаётся с номером исчезнувшей локальной заметки. Скачанная заново, она
// получит новый номер, и уборка после «скрыть от ИИ» этот обзор не найдёт. Держится
// это чтением: обзор отдаётся модели, только если все его заметки живы (coversOnlyLiveNotes).
// Мутация: в coversOnlyLiveNotes вернуть true — красный.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';

vi.mock('../../../../shared/errors/reportError', () => ({ reportError: vi.fn() }));
vi.mock('../../../../core/auth', async importActual => ({ ...(await importActual<object>()), getCurrentUser: () => ({ uid: 'u_dg' }) }));
vi.mock('../../../../core/services/LocalStoreSyncService', () => ({ LocalStoreSyncService: { scheduleStoreDelete: vi.fn(), scheduleStoreSync: vi.fn() } }));

import { getLocalDb } from '../../../../core/storage/localDb';
import { setEncryptionEnabled, setProfileLoaded } from '../../../../core/crypto/cryptoHelpers';
import { LocalDocumentService } from '../../../../core/services/LocalDocumentService';
import { AIMonthlyDigestService } from '../AIMonthlyDigestService';
import { LocalStoreSyncService } from '../../../../core/services/LocalStoreSyncService';

const U = 'u_dg';
const doc = (id: string) => ({ id, uuid: `cloud-${id}`, guestId: U, title: id, linkedCloudId: `cloud-${id}`, currentVersion: 1, totalWords: 1, totalDuration: 0, sessionsCount: 1, firstSessionAt: 1, lastSessionAt: 1, tags: [] });
const entry = (id: string) => ({ documentId: id, date: '2026-11-0' + (id === 'A' ? '1' : '2'), month: '2026-11', summary: 's', facts: [] });

beforeEach(async () => {
  setProfileLoaded(U, true);
  setEncryptionEnabled(U, false);
  const db = await getLocalDb(U);
  for (const s of ['documents', 'aiTimeline', 'aiMonthlyDigest', 'aiSummaries'] as const) await db.clear(s);
  for (const id of ['A', 'B']) {
    await db.put('documents', doc(id) as never);
    await db.put('aiTimeline', entry(id) as never);
    await db.put('aiSummaries', { documentId: id, summary: 's', tone: '', frequentWords: [], insights: [], themes: [], extractedFacts: [], processedAt: 1 } as never);
  }
  await db.put('aiMonthlyDigest', { month: '2026-11', narrative: 'MARKER_DG обзор', noteIds: ['A', 'B'], noteCount: 2, generatedAt: Date.now() } as never);
});

describe('обзор месяца после «убрать локальную копию»', () => {
  it('КОНТРОЛЬ: обе заметки на месте — обзор отдаётся', async () => {
    expect((await AIMonthlyDigestService.get('2026-11'))?.narrative).toContain('MARKER_DG');
  });

  it('локальную копию A убрали — обзор с её номером модели не отдаётся', async () => {
    await LocalDocumentService.deleteDocument('A', U);
    expect(await AIMonthlyDigestService.get('2026-11')).toBeUndefined();
    expect(await AIMonthlyDigestService.getRecent(3)).toEqual([]);
  });
});

// Дейлик 01.12 Н-1: «Обновить профиль» после «убрать локальную копию» стирал обзор месяца
// и в облаке (deleteMonth → scheduleStoreDelete). Мутация: убрать ранний выход по
// незнакомому номеру → красный. Контроль: скрытая заметка — обзор удаляется (приватность).
describe('пересборка обзора месяца не стирает его из-за незнакомого номера', () => {
  it('копию A убрали — пересборка месяца ничего не удаляет ни здесь, ни в облаке', async () => {
    await LocalDocumentService.deleteDocument('A', U);
    vi.mocked(LocalStoreSyncService.scheduleStoreDelete).mockClear();
    expect(await AIMonthlyDigestService.generateForMonth('2026-11', { charge: 'user' } as never)).toBe(true);
    expect(LocalStoreSyncService.scheduleStoreDelete).not.toHaveBeenCalledWith('aiMonthlyDigest', '2026-11', expect.anything());
    expect(await (await getLocalDb(U)).get('aiMonthlyDigest', '2026-11')).toBeDefined();
  });

  it('КОНТРОЛЬ: заметку B скрыли от ИИ — обзор месяца удаляется', async () => {
    const db = await getLocalDb(U);
    await db.put('documents', { ...doc('B'), excludedFromAI: true } as never);
    vi.mocked(LocalStoreSyncService.scheduleStoreDelete).mockClear();
    expect(await AIMonthlyDigestService.generateForMonth('2026-11', { charge: 'user' } as never)).toBe(true);
    expect(LocalStoreSyncService.scheduleStoreDelete).toHaveBeenCalledWith('aiMonthlyDigest', '2026-11', 'any');
  });
});
