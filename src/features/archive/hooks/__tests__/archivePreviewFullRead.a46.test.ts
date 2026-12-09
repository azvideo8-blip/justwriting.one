// Аудит 0.11.46: патч превью (Н-2) есть только в refreshRows; полное чтение (fetchSessions) —
// в т.ч. новый ранний выход Н-4 — превью не обновляет.
// Мутация: убрать setPreviewSession(freshPreview…) в fetchSessions — красный.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { subDays } from 'date-fns';
import { clearAllLocalStores, getLocalDb } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { DocumentService } from '@/core/services/DocumentService';
import { VersionService } from '@/core/services/VersionService';
import { StorageService } from '@/core/services/StorageService';
import { useArchiveSessions } from '../useArchiveSessions';
import type { Document } from '@/types';
import type { AppUser } from '@/core/auth/types';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const UID = 'u_audit46_pfr';
const user = { uid: UID } as AppUser;
const setVisibility = (v: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('preview after full read via Н-4 branch', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); vi.restoreAllMocks(); });

  it('tag edit from open preview keeps tag added in other tab', async () => {
    const at = subDays(new Date(), 3);
    const x = await LocalDocumentService.createDocument(UID, { title: 'SYNTH_X' });
    const p = await LocalDocumentService.createDocument(UID, { title: 'SYNTH_P' });
    await LocalDocumentService.updateTags(p, ['T0'], UID);
    const db = await getLocalDb(UID);
    const doc = (await db.get('documents', x))!;
    await db.put('documents', { ...doc, linkedCloudId: doc.uuid, totalWords: 3, lastSessionAt: at.getTime(), firstSessionAt: at.getTime(), currentVersion: 1, lastSyncedCloudVersion: 1 });
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{
      id: doc.uuid!, userId: UID, title: 'SYNTH_X', currentVersion: 1, totalWords: 3, totalDuration: 60,
      sessionsCount: 1, firstSessionAt: at, lastSessionAt: at,
    } as Document]);
    vi.spyOn(VersionService, 'getVersions').mockResolvedValue([]);

    const tabB = renderHook(() => useArchiveSessions(user, UID, k => k));
    await waitFor(() => expect(tabB.result.current.listState.status).toBe('data'));
    await act(async () => { await tabB.result.current.openPreview(tabB.result.current.sessions.find(s => s.id === p)!); });

    act(() => setVisibility('hidden'));
    expect((await StorageService.removeLocalCopy(x, UID)).removed).toBe(true);   // вкладка A
    await LocalDocumentService.updateTags(p, ['T0', 'T_A'], UID);                  // вкладка A
    act(() => setVisibility('visible'));
    await act(async () => { await new Promise(r => setTimeout(r, 500)); });
    await waitFor(() => expect(tabB.result.current.listState.status).toBe('data'));

    expect(tabB.result.current.sessions.find(s => s.id === p)!.tags, 'список').toContain('T_A');
    const prev = tabB.result.current.previewSession!;
    await act(async () => { await tabB.result.current.handleTagsChange(prev, [...(prev.tags ?? []), 'T_B']); });
    expect((await LocalDocumentService.getDocument(p, UID))?.tags, 'тег вкладки A снят правкой из превью').toContain('T_A');
  });
});
