import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ArchiveSession } from '../types';

/** UX-5: «Обсудить с ИИ» из заметки — один шаг в чат с этой заметкой.
 *  `/ai?doc=` принимает и локальный, и постоянный id (DA-4); берём `session.id`,
 *  как грани профиля (`ProfileFacets`). Переход даёт провайдер у корня внутри
 *  Router: без него (тесты, превью вне приложения) входа просто нет. */
type Discuss = (session: Pick<ArchiveSession, 'id'>) => void;
const DiscussNoteContext = createContext<Discuss | null>(null);

export function DiscussNoteProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const discuss = useCallback<Discuss>((session) => { void navigate(`/ai?doc=${session.id}`); }, [navigate]);
  return <DiscussNoteContext.Provider value={discuss}>{children}</DiscussNoteContext.Provider>;
}

/** Скрытой от ИИ заметке входа нет — чат всё равно не отдал бы её модели. */
export function useDiscussNote(session: Pick<ArchiveSession, 'id' | 'excludedFromAI'> | null): (() => void) | undefined {
  const discuss = useContext(DiscussNoteContext);
  if (!discuss || !session || session.excludedFromAI === true) return undefined;
  return () => discuss(session);
}
