// Аудит 03.12-2 (A36-1), L-2: «облако только ставит скрытие». Липкость считалась по
// снимку до забора, и скрытие, поставленное во время забора, снималось.
// Настоящие SyncService/CloudSyncService/LocalStorageService поверх fake-indexeddb;
// подменён только край облака (список заметок и версии).
// Мутации: вернуть `excludedFromAI: stickyExcluded` в reconcileOneLinked → красный 2;
// писать trashedAt / скрытие из облака без проверки «грязного» поля → красный 3 / 4.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { SyncService } from '../SyncService';
import { DocumentService } from '../DocumentService';
import { VersionService } from '../VersionService';
import { LocalDocumentService } from '../LocalDocumentService';
import { getLocalDb } from '../../storage/localDb';
import * as cryptoHelpers from '../../crypto/cryptoHelpers';
import * as encryptModule from '../../crypto/encrypt';
import { registerActiveEditorDocIdGetter } from '../../sync/activeEditor';

const userId = 'user_a36';
const localDocId = 'local_a36';
const cloudDocId = 'cloud_a36';

async function seed(excluded: boolean) {
  const db = await getLocalDb(userId);
  await db.put('documents', {
    id: localDocId, guestId: userId, title: 'MARKER_A36', currentVersion: 1, totalWords: 10, totalDuration: 100,
    sessionsCount: 1, firstSessionAt: 1000, lastSessionAt: 1000, tags: [], linkedCloudId: cloudDocId,
    lastSyncedCloudVersion: 1, lastSeenCloudUpdatedAt: '2026-09-19T10:00:00.000Z',
    ...(excluded ? { excludedFromAI: true } : {}),
  } as never);
  return db;
}
const cloudRow = () => [{ id: cloudDocId, title: 'MARKER_A36', currentVersion: 2, excludedFromAI: false, updatedAt: new Date('2026-09-19T12:00:00.000Z') }];
const versions = [{ version: 1, content: 'v1', wordCount: 1 }, { version: 2, content: 'v2 с телефона', wordCount: 3 }];

describe('L-2: скрытие, поставленное здесь, забор не снимает', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(cryptoHelpers, 'getEncryptionEnabled').mockReturnValue(false);
    vi.spyOn(encryptModule, 'getSessionKey').mockReturnValue({} as CryptoKey);
    registerActiveEditorDocIdGetter(() => null);
    const db = await getLocalDb(userId);
    await db.clear('documents'); await db.clear('versions'); await db.clear('syncQueue');
  });
  afterEach(() => vi.restoreAllMocks());

  it('КОНТРОЛЬ: скрыта до забора — остаётся скрытой', async () => {
    const db = await seed(true);
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue(cloudRow() as never);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue(versions as never);
    await SyncService.reconcileLinkedDocuments(userId);
    const doc = await db.get('documents', localDocId);
    expect(doc?.currentVersion).toBe(2);
    expect(doc?.excludedFromAI).toBe(true);
  });

  it('человек скрыл заметку, пока забор качал её версии, — скрытие не снимается', async () => {
    const db = await seed(false);
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue(cloudRow() as never);
    vi.spyOn(VersionService, 'getVersions').mockImplementation(async () => {
      // тот же писатель, что у кнопки «скрыть от ИИ»
      await LocalDocumentService.updateExcludedFromAI(localDocId, true, userId);
      return versions as never;
    });
    await SyncService.reconcileLinkedDocuments(userId);
    const doc = await db.get('documents', localDocId);
    expect(doc?.currentVersion).toBe(2); // забор применился
    expect(doc?.excludedFromAI, 'забор снял скрытие, поставленное на этом устройстве').toBe(true);
  });

  it('корзина, выбранная здесь и ещё не досланная, облаком не снимается', async () => {
    const db = await seed(false);
    const doc0 = await db.get('documents', localDocId);
    await db.put('documents', { ...doc0!, trashedAt: 5000, metadataDirty: true, metadataDirtyFields: ['trashedAt'] } as never);
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue(cloudRow() as never);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue(versions as never);
    await SyncService.reconcileLinkedDocuments(userId);
    const doc = await db.get('documents', localDocId);
    expect(doc?.currentVersion).toBe(2);
    expect(doc?.trashedAt).toBe(5000);
  });

  it('снятое здесь скрытие, ещё не досланное, облачное «скрыта» не возвращает', async () => {
    const db = await seed(false);
    const doc0 = await db.get('documents', localDocId);
    await db.put('documents', { ...doc0!, excludedFromAI: false, metadataDirty: true, metadataDirtyFields: ['excludedFromAI'] } as never);
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{ ...cloudRow()[0]!, excludedFromAI: true }] as never);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue(versions as never);
    await SyncService.reconcileLinkedDocuments(userId);
    const doc = await db.get('documents', localDocId);
    expect(doc?.currentVersion).toBe(2);
    expect(doc?.excludedFromAI).toBe(false);
  });
});
