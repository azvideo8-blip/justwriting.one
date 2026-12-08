// Дейлик 08.12: AR-1 снял перечитку архива при возврате во вкладку (0.11.43, d07: ≥ 30 с).
// Своя правка в соседней вкладке (теги) в общей базе — событий между вкладками о ней нет
// (канал только у sync.notesPulled). Архив во вкладке B держит старые теги; правка тегов
// из B пишет массив целиком (updateArchiveField) — тег из вкладки A снят и в базе.
// Две копии хука на одной (fake) IndexedDB = две вкладки: своя правка одной до другой не доходит.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { useArchiveSessions } from '@/features/archive/hooks/useArchiveSessions';

vi.mock('@/shared/components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('@/features/archive/hooks/useArchiveWordCloud', () => ({ rebuildWordCloud: vi.fn().mockResolvedValue(undefined) }));

const UID = 'guest_audit0812_tabs';
const setVisibility = (v: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('архив в двух вкладках', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); localStorage.clear(); });

  it('правка тегов во вкладке B не снимает тег, поставленный во вкладке A', async () => {
    const id = await LocalDocumentService.createDocument(UID, { title: 'MARKER_DAILY_0812_TABS' });
    await LocalDocumentService.updateTags(id, ['MARKER_A0'], UID);
    const mount = () => renderHook(() => useArchiveSessions(null, UID, k => k));
    const tabA = mount();
    const tabB = mount();
    for (const tab of [tabA, tabB]) await waitFor(() => expect(tab.result.current.listState.status).toBe('data'));

    act(() => setVisibility('hidden'));        // ушли из вкладки B
    const rowA = tabA.result.current.sessions.find(s => s.id === id)!;
    await act(async () => { await tabA.result.current.handleTagsChange(rowA, ['MARKER_A0', 'MARKER_A1']); });
    const realNow = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(realNow + 60_000);
    act(() => setVisibility('visible'));       // вернулись через минуту
    await act(async () => { await new Promise(r => setTimeout(r, 300)); });
    vi.restoreAllMocks();

    const rowB = tabB.result.current.sessions.find(s => s.id === id)!;
    await act(async () => { await tabB.result.current.handleTagsChange(rowB, [...(rowB.tags ?? []), 'MARKER_B']); });
    const doc = await LocalDocumentService.getDocument(id, UID);
    expect(doc?.tags, 'тег из вкладки A снят').toContain('MARKER_A1');
  });
});
