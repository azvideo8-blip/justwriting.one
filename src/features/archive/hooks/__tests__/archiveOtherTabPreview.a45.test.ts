// Аудит 09.12 A45. Синтетика (MARKER_DAILY_A45). 3c5fa182: возврат во вкладку перечитывает
// строки списка (`sessions`), но не открытое превью (`previewSession`, useArchiveSessions.ts:72;
// DocumentPreview.tsx:79-84 берёт session из него). Правка тегов из открытого превью пишет
// старый массив целиком (updateArchiveField) — тег из соседней вкладки снимается в базе.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { useArchiveSessions } from '@/features/archive/hooks/useArchiveSessions';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const UID = 'guest_a45_preview';
const setVisibility = (v: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('A45: архив в двух вкладках, открытое превью', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); });

  it('правка тегов из открытого превью во вкладке B не снимает тег вкладки A', async () => {
    const id = await LocalDocumentService.createDocument(UID, { title: 'MARKER_DAILY_A45_PREVIEW' });
    await LocalDocumentService.updateTags(id, ['MARKER_A0'], UID);
    const mount = () => renderHook(() => useArchiveSessions(null, UID, k => k));
    const tabA = mount();
    const tabB = mount();
    for (const tab of [tabA, tabB]) await waitFor(() => expect(tab.result.current.listState.status).toBe('data'));
    await act(async () => { await tabB.result.current.openPreview(tabB.result.current.sessions.find(s => s.id === id)!); });

    act(() => setVisibility('hidden'));
    const rowA = tabA.result.current.sessions.find(s => s.id === id)!;
    await act(async () => { await tabA.result.current.handleTagsChange(rowA, ['MARKER_A0', 'MARKER_A1']); });
    act(() => setVisibility('visible'));
    await act(async () => { await new Promise(r => setTimeout(r, 300)); });

    expect(tabB.result.current.sessions.find(s => s.id === id)!.tags, 'список обновился').toContain('MARKER_A1');
    const p = tabB.result.current.previewSession!;
    await act(async () => { await tabB.result.current.handleTagsChange(p, [...(p.tags ?? []), 'MARKER_B']); });
    const doc = await LocalDocumentService.getDocument(id, UID);
    expect(doc?.tags, 'тег из вкладки A снят правкой из превью').toContain('MARKER_A1');
  });
});
