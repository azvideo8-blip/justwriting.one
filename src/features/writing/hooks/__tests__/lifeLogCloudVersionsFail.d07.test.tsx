// Дейлик 07.12 Н-3 (0.11.42), пункт 2 журнала: «Если журнал прочитать не удалось … итог «Сегодня»
// не показывает неверное число». Облачная заметка без локальной копии, правленная сегодня:
// версии из облака не прочитались (useLifeLog.ts:138-142) — «Сегодня» = объём всей заметки
// (#101), а журнал считает себя прочитанным (cloudUnknown=false, daysUnknown=false).
// Мутация: снять `versionsFailed = true` в catch версий — красный.
import 'fake-indexeddb/auto';
import React, { type ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { LanguageProvider } from '@/shared/i18n';
import { useLifeLog } from '@/features/writing/hooks/useLifeLog';
import { DocumentService } from '@/core/services/DocumentService';
import { VersionService } from '@/core/services/VersionService';
import * as queueOps from '@/core/services/syncQueueOps';

const UID = 'u_d07_cloud';
const wrapper = ({ children }: { children: ReactNode }) => React.createElement(LanguageProvider, null, children);

describe('дейлик 07.12: сбой чтения облачных версий — «Сегодня» не выдумывается', () => {
  it('версии не прочитались — итог дня «неизвестно», а не объём заметки', async () => {
    const now = new Date();
    vi.spyOn(queueOps, 'pendingRemovalIds').mockResolvedValue(new Set());
    vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([{
      id: 'cloud_marker', title: 'MARKER_D07', totalWords: 5000, totalDuration: 600,
      currentVersion: 40, sessionsCount: 40, firstSessionAt: new Date(now.getTime() - 30 * 86400_000),
      lastSessionAt: now, tags: [],
    } as never]);
    vi.spyOn(VersionService, 'getVersions').mockRejectedValue(new Error('MARKER_D07 network'));
    const { result } = renderHook(() => useLifeLog(UID, false), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    const { summary, cloudUnknown, daysUnknown } = result.current;
    const shownAsKnown = !cloudUnknown && !daysUnknown; // LifeLogPanel.tsx:142 summaryKnown
    // Сегодня дописано неизвестно сколько; объём всей заметки — не «сегодня».
    expect({ shownAsKnown, todayWords: summary.totalWords }).not.toEqual({ shownAsKnown: true, todayWords: 5000 });
  });
});
