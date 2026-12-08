// Дейлик 08.12: журнал главного зовёт loadAllSessions(userId, { uid: userId }) —
// idsToQuery = [uid, userId] = два одинаковых прохода: список облака и полный обход
// подходов читаются дважды на каждое сохранение/корзину (и на каждый из двух экземпляров).
import 'fake-indexeddb/auto';
import React, { type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { clearAllLocalStores } from '@/core/storage/localDb';
import { LocalDocumentService } from '@/core/services/LocalDocumentService';
import { LocalVersionService } from '@/core/services/LocalVersionService';
import { DocumentService } from '@/core/services/DocumentService';
import { LanguageProvider } from '@/shared/i18n';
import { useLifeLog } from '@/features/writing/hooks/useLifeLog';

const UID = 'u_audit0812';
const wrapper = ({ children }: { children: ReactNode }) => React.createElement(LanguageProvider, null, children);

describe('журнал главного: одно чтение облака на одно обновление', () => {
  beforeEach(async () => { await clearAllLocalStores(UID); vi.restoreAllMocks(); });

  it('signed-in: getUserDocuments и getAllDocumentSittings — по разу', async () => {
    await LocalDocumentService.createDocument(UID, { title: 'MARKER_DAILY_0812' });
    const cloud = vi.spyOn(DocumentService, 'getUserDocuments').mockResolvedValue([]);
    const sittings = vi.spyOn(LocalVersionService, 'getAllDocumentSittings');
    const log = renderHook(() => useLifeLog(UID, false), { wrapper });
    await waitFor(() => expect(log.result.current.loading).toBe(false));
    expect({ cloud: cloud.mock.calls.length, sittings: sittings.mock.calls.length }).toEqual({ cloud: 1, sittings: 1 });
  });
});
