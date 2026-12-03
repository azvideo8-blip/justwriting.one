import { peekPullRewind, clearPullRewind } from '../../../core/sync/pullRewind';
import { aiWipeMarkPending } from '../../../core/ai/aiWipeSeen';
import { useRef, useEffect, useCallback } from 'react';
import { getCurrentUser } from '../../../core/auth';
import { reportError } from '../../../shared/errors/reportError';
import { useActivityLogStore } from '../../../shared/activity/useActivityLogStore';
import { cloudSyncEnabled } from '../../../core/sync/cloudSyncEnabled';
// Курсор — общая формула с сетевым фуззом; чистая функция, чтобы тест hook'а
// не подменял её своим mock'ом.
import { nextPullCursor, pullSince } from '../services/pullCursor';
// BS (N-2): SyncService, CloudSyncService, LocalStoreSyncService и AIEmbeddingService
// грузятся по требованию в начале прохода (см. runPass) — статическое ребро отсюда
// утаскивало весь движок синка, включая сегментный формат диалогов, в стартовый кусок.

/**
 * Фоновый проход, который **не обращается к ИИ**.
 *
 * Раньше здесь жил конвейер, сам отправлявший текст заметок поставщику ИИ по
 * таймеру: сводки, векторы, грани профиля, портрет, консолидация, таксономия.
 * Он убран целиком — разбор заметки делается только по нажатию (кнопка ✨ у
 * заметки, `NoteAnalysisService`). Осталось то, что лишь возвращает домой уже
 * существующие данные и никуда ничего не отправляет:
 *
 * - заметки и разбор, потерянные при очистке устройства, тянутся из облака;
 * - разбор, приехавший раньше своей заметки, привязывается к ней;
 * - начатая догрузка векторов из облака продолжается каждым проходом (В-1), пока
 *   не дойдёт до конца;
 * - векторы, посчитанные при запертом хранилище, дописываются в облако.
 *
 * Всё это — операции синхронизации, поэтому подчиняются тумблеру автосинка, а
 * не согласию на обработку ИИ.
 */

const IDLE_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 120_000;
// Быстрая полоса на видимой вкладке (владелец 30.11: «чтобы всё работало молниеносно»).
const FAST_POLL_MS = 15_000;
const PULL_FIRST_WINDOW_MS = 24 * 60 * 60_000;
const AI_RESTORE_RETRY_MS = 30 * 60_000;

// EX-1: повторить локальную уборку, которая отказала (дайджест/грань/портрет).
async function retryLocalPurges(uid: string): Promise<void> {
  try {
    const { retryPendingLocalPurges } = await import('../services/pendingLocalPurges');
    await retryPendingLocalPurges(uid);
  } catch (e) {
    reportError(e, { action: 'backgroundSync_retryPendingLocalPurges' });
  }
}

/**
 * Быстрая полоса: только дешёвые заборы, без суточных шагов. Зовётся из
 * медленного прохода, по возврату во вкладку (без паузы 5 с) и раз в 15 с на
 * видимой вкладке. `notes: false` — на возврате во вкладку заметки забирает
 * свой вход (AppProviders, SYNC-CURSOR-2), второй забор не нужен.
 */
export async function fastPull(uid: string, notes: boolean, countHolds: boolean): Promise<void> {
  // 0049: голова не сдвинулась с прошлого чистого прохода — забирать нечего,
  // один запрос вместо пяти. Нет ответа — забираем как раньше.
  const headKey = `sync_head_seen_${uid}`;
  let head: string | null = null;
  try {
    const { fetchSyncHead } = await import('../../../core/sync/syncHead');
    head = await fetchSyncHead();
  } catch {
    head = null;
  }
  // SYS-5: удаление уступило чужой версии — облако не двинулось, но здешнюю копию
  // надо вернуть: заявка отменяет ранний выход и откатывает курсор ИИ-данных.
  // 0054: стирание данных ИИ на другом устройстве — стереть здешние разборы и
  // поставить заявку «перечитать с начала» до её чтения ниже.
  if (head !== null && aiWipeMarkPending(uid, head)) {
    try {
      const { applyAiWipeMark } = await import('../services/aiWipeMark');
      await applyAiWipeMark(uid, head);
    } catch (e) {
      reportError(e, { action: 'backgroundSync_aiWipeMark' });
    }
  }
  const rewind = peekPullRewind(uid);
  if (rewind === null && head !== null && head === localStorage.getItem(headKey)) return;
  // Отпечаток запоминается, только когда оба забора прошли чисто и заметки тоже
  // проверялись (`notes`): иначе пропущенное больше не забралось бы.
  let notesClean = false;
  let aiClean = false;

  const { SyncService } = await import('../../../core/services/SyncService');
  const { restoreAIDataFromCloud } = await import('../services/AIRestoreService');
  if (notes) {
    // DA-10 (владелец 27.11): заметки забирались только на входе, по возврату во
    // вкладку и сети — вкладка, всё время открытая на экране, не видела правок с
    // телефона. Теперь проход забирает и их, но дёшево: только видимая вкладка
    // (скрытую догонит забор по видимости) и только если серверная отметка
    // изменений ушла вперёд с прошлого фонового забора — два `limit 1`, а не
    // забор: тот при заметке «только на устройстве» читает весь список облака
    // (перепривязка), и раз в 120 с в каждой вкладке это было бы дорого.
    if (typeof document === 'undefined' || !document.hidden) {
      try {
        const { fetchServerCursor, isServerCursorAhead } = await import('../../../core/sync/changeCursor');
        const seenKey = `bg_pull_seen_cursor_${uid}`;
        const server = await fetchServerCursor(uid);
        if (!isServerCursorAhead(server, localStorage.getItem(seenKey))) notesClean = true;
        else {
          const { syncPullByRevEnabled } = await import('../../../core/sync/syncFlags');
          if (await syncPullByRevEnabled(uid) && !SyncService.isRevPullUnavailable(uid)) {
            const res = await SyncService.pullNotes(uid); // намеренно: skipped/corrupted — уже применённое (пропуск своих, нечитаемые версии названы самим забором), отметку не держат
            // Дейлик 29.11 (Н-2): отметка «увидена» — только на чистом заборе, как у
            // checkAndSyncCursor: сейф заперт, забор встал на занятой строке или не
            // применил — следующий проход заберёт снова. Отложенные (deferred) отметку
            // не держат: это накопленный хвост стойко нечитаемых строк, каждый забор
            // перечитывает его сам, а иначе одна такая строка гоняла бы полный забор
            // раз в 120 с (ревью 0.11.30).
            const clean = !res.locked && !res.paused && (res.failed ?? 0) === 0;
            if (server && clean) localStorage.setItem(seenKey, server);
            notesClean = clean;
          } else {
            const { checkAndSyncCursor } = await import('../../../core/sync/changeCursor');
            // Свою отметку здесь не ставим: у checkAndSyncCursor свой курсор, и он
            // сам не двигает его на неполном проходе — следующий проход повторит.
            await checkAndSyncCursor(uid);
          }
        }
      } catch (e) {
        reportError(e, { action: 'backgroundSync_pullNotes' });
      }
    }
  }
  // Журнал прода 30.11: ноутбук проснулся в 19:06, а диалог с телефона забрал
  // только в 19:14 — проход сначала шёл суточной сверкой заметок (весь список
  // облака, 6 мин). Дешёвый забор по курсору — раньше тяжёлых суточных шагов.
  // Каждый проход, а не однократно: заметки приезжают из облака по одной,
  // и приехавшая позже всё ещё должна найти свой разбор. Дёшево, когда
  // осиротевшего ничего нет — выходит до всякого хеширования.
  // Разбор и диалоги, сделанные на другом устройстве, забираем каждый проход,
  // а не раз в день: раньше разбор с компьютера доезжал до ноутбука только
  // на следующие сутки. Берём изменённое после прошлого забора; курсор — по
  // серверной отметке строки (W-5), поэтому запаса на часы нет (pullSince).
  try {
    const pullKey = `ai_pull_since_${uid}`;
    const startedAt = Date.now();
    const stored = Number(localStorage.getItem(pullKey)) || startedAt - PULL_FIRST_WINDOW_MS;
    const last = rewind === null ? stored : Math.min(stored, rewind);
    const pulled = await restoreAIDataFromCloud(uid, { sinceMs: pullSince(last), countHolds });
    // Формула — общая с сетевым фуззом (pullCursor.ts): по отметке, реально
    // увиденной в облаке, с часами устройства только как потолком.
    // Раздел упал (сбой чтения облака) — курсор стоит: иначе непрочитанное за
    // это окно больше не приедет («нет ответа» ≠ «нечего забирать»). Повтор
    // перечитает окно целиком, запись строк идемпотентна.
    if (!pulled.skippedLocked && !pulled.sectionFailed) {
      localStorage.setItem(pullKey, String(nextPullCursor(startedAt, last, pulled.maxUpdatedAt)));
      // Удержанный отказом курсор — забор неполный: голову не запоминаем, тик повторит.
      aiClean = (pulled.failed ?? 0) === 0 && !pulled.cursorHeld;
      // EC-8 (исследование 03.12, W-4): заявка «с начала» (отметка неизвестна) исполняется
      // один раз — полный проход прошёл, дальше неполное держит обычный курсор. Иначе
      // любая стойко отказывающая запись делала полный перечит каждым тиком 15 с.
      if (rewind !== null && (aiClean || rewind === 0)) clearPullRewind(uid, rewind);
    }
  } catch (e) {
    reportError(e, { action: 'backgroundSync_pullAIData' });
  }
  if (head !== null && notes && notesClean && aiClean) localStorage.setItem(headKey, head);
}

/** Выгрузка при уходе в фон: iOS может заморозить вкладку раньше таймера 1,5 с. */
async function flushOnHide(uid: string): Promise<void> {
  if (!cloudSyncEnabled(uid)) return;
  try {
    const { LocalStoreSyncService } = await import('../../../core/services/LocalStoreSyncService');
    const { SyncService } = await import('../../../core/services/SyncService');
    await Promise.all([LocalStoreSyncService.flushPending(), SyncService.syncPending(uid)]);
  } catch (e) {
    reportError(e, { action: 'backgroundSync_flushOnHide' });
  }
}

export function useBackgroundSync(): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const runningRef = useRef(false);
  // BR-10: возврат сети во время идущего прохода раньше молча отбрасывался, и
  // заметка ждала опроса (≤120 с) с порогом возраста 5 мин. Флаг догоняет
  // ссып сразу после того прохода.
  const pendingSweepRef = useRef(false);
  const runPassRef = useRef<((sweepNow?: boolean) => Promise<void>) | null>(null);
  // Жив ли ещё хук: догон в `finally` обязан молчать после unmount.
  const aliveRef = useRef(true);
  const fastRunningRef = useRef(false);
  const runFastRef = useRef<((notes: boolean, countHolds?: boolean) => Promise<void>) | null>(null);
  const fastPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Свой замок: дешёвый забор не ждёт тяжёлого прохода, и два дешёвых не идут разом.
  // countHolds — только из медленного прохода: удержания отказов считаются его шагом.
  // Вызов во время идущего забора (тычок, тик) не теряется: после него — ещё один.
  const fastAgainRef = useRef(false);
  // Дейлик 02.12 Н-3: отложенный вызов из медленного прохода просил считать удержания —
  // повтор обязан это сделать, иначе отпуск отказа откладывается.
  const fastAgainCountRef = useRef(false);
  const runFast = useCallback(async (notes: boolean, countHolds = false): Promise<void> => {
    if (fastRunningRef.current) {
      fastAgainRef.current = true;
      if (countHolds) fastAgainCountRef.current = true;
      return;
    }
    const uid = getCurrentUser()?.uid;
    if (!uid || !cloudSyncEnabled(uid)) return;
    fastRunningRef.current = true;
    try {
      await fastPull(uid, notes, countHolds);
    } catch (e) {
      reportError(e, { action: 'backgroundSync_fastPull' });
    } finally {
      fastRunningRef.current = false;
      if (fastAgainRef.current && aliveRef.current) {
        fastAgainRef.current = false;
        const againCount = fastAgainCountRef.current;
        fastAgainCountRef.current = false;
        void runFastRef.current?.(true, againCount);
      }
    }
  }, []);
  useEffect(() => { runFastRef.current = runFast; }, [runFast]);

  const runPass = useCallback(async (sweepNow = false) => {
    if (runningRef.current) {
      if (sweepNow) pendingSweepRef.current = true;
      return;
    }
    const uid = getCurrentUser()?.uid;
    if (!uid) return;

    runningRef.current = true;
    try {
      // BS (N-2): граница «первый проход после входа» уже асинхронная — здесь и
      // подгружаем движок, по одному сервису и только тот, что нужен этому проходу.
      // Отказ куска попадает в общий catch прохода: очередь живёт в IndexedDB и в
      // журнале localStorage, так что «кусок не пришёл» не читается как
      // «синхронизировать нечего» — следующий проход повторит.
      const { SyncService } = await import('../../../core/services/SyncService');
      // D-22: Автоматический дренаж очереди синхронизации уважает переключатель
      // автосинхронизации (без force: true). При выключенной синхронизации уходят
      // только отложенные удаления заметок (PR-1), текста — никакого.
      try {
        await SyncService.syncPending(uid);
      } catch (e) {
        reportError(e, { action: 'backgroundSync_syncPending' });
      }

      // Дейлик 24.11 (Н-1): уборка локальная и от тумблера выгрузки не зависит.
      // При включённой синхронизации она идёт в конце прохода — после забора из
      // облака, который мог вернуть то, что убираем.
      if (!cloudSyncEnabled(uid)) {
        await retryLocalPurges(uid);
        return;
      }
      const { CloudSyncService } = await import('../../../core/services/CloudSyncService');
      // Лениво: сервис восстановления нужен только при включённой синхронизации,
      // а не на старте (бюджет стартового куска).
      const { restoreAIDataFromCloud, reattachOrphanedAnalysis, continueEmbeddingDownload } = await import('../services/AIRestoreService');
      // Быстрая полоса (заметки по курсору, диалоги и разбор) — общая с опросом 15 с
      // и возвратом во вкладку; идёт раньше тяжёлых суточных шагов (прод 30.11:
      // диалог с телефона ждал 8 мин за сверкой заметок).
      await runFastRef.current?.(true, true);

      // Раз в сутки на аккаунт: вернуть заметки и разбор, которых на
      // устройстве нет. Оба сканирования ниже читают только локальные
      // хранилища, поэтому после очистки они бы сочли, что ничего никогда
      // не было.
      // AUD-13: ключ по аккаунту, а не глобальный — иначе выход и вход другим
      // человеком снимал (или навязывал) чужой троттлинг. Ставится только после
      // полного успеха: упавший проход не должен откладывать повтор на сутки.
      // C2: отметки раздельные — заметки и ИИ-данные. Неполный список облака
      // (битый ряд) даёт `hasMore` надолго; с общей отметкой каждые 120 с заново
      // шёл и полный restoreAIDataFromCloud. ИИ-данные от заметок не зависят:
      // строка без заметки на устройстве сохраняется, её довяжет
      // reattachOrphanedAnalysis (AIRestoreService.ts:422).
      const today = new Date().toISOString().slice(0, 10);
      const restoreDoneKey = `ai_restore_done_date_${uid}`;
      const notesDoneKey = `notes_restore_done_date_${uid}`;
      if (localStorage.getItem(notesDoneKey) !== today) {
        try {
          const { restored, hasMore, throttled, locked } = await CloudSyncService.restoreMissingDocuments(uid);
          if (restored > 0) {
            useActivityLogStore.getState().addActivity(
              'activity_cloud_restored_notes',
              { action: 'restoreMissingDocuments', restored, hasMore },
              'info',
              'sync',
            );
          }
          // DY10-4: запертый сейф — проход не состоялся, отметку не ставим (как
          // skippedLocked у ИИ-отметки ниже).
          if (!hasMore && !throttled && !locked) localStorage.setItem(notesDoneKey, today);
        } catch (e) {
          reportError(e, { action: 'backgroundSync_restoreFromCloud' });
        }
      }
      // Журнал владельца 30.10: полный проход ИИ-данных тяжёлый (десятки МБ).
      // Упал — не повторять его каждые 120 с, а подождать 30 минут; отметка
      // «сделано за сегодня» по-прежнему ставится только после полного успеха.
      const restoreRetryKey = `ai_restore_retry_after_${uid}`;
      const retryAfter = Number(localStorage.getItem(restoreRetryKey)) || 0;
      // Замок быстрой полосы: полный и дешёвый заборы ИИ-данных пишут одни и те же
      // хранилища — не идут разом. Занято — полный повторит следующий проход
      // (отметка «сделано» ставится только после успеха).
      if (localStorage.getItem(restoreDoneKey) !== today && Date.now() >= retryAfter && !fastRunningRef.current) {
        const backOff = () => localStorage.setItem(restoreRetryKey, String(Date.now() + AI_RESTORE_RETRY_MS));
        fastRunningRef.current = true;
        try {
          const aiRestored = await restoreAIDataFromCloud(uid);
          if (!aiRestored.skippedLocked && (aiRestored.failed ?? 0) === 0 && !aiRestored.sectionFailed) {
            localStorage.setItem(restoreDoneKey, today);
            localStorage.removeItem(restoreRetryKey);
          } else if (!aiRestored.skippedLocked) {
            backOff();
          }
        } catch (e) {
          backOff();
          reportError(e, { action: 'backgroundSync_restoreFromCloud' });
        } finally {
          fastRunningRef.current = false;
        }
      }

      // В-1 (замер 08.10.2026): начатая догрузка векторов продолжается ЭТИМ
      // проходом, а не следующим днём. Полный проход — раз в сутки (ключ выше),
      // и на потолке прошлой сборки в 100 записей архив в 1000 заметок догружался
      // десять суток, всё это время `indexPending` ждал облако и не трогал заметки,
      // которых в нём нет вовсе. Первый запуск по-прежнему решает полный проход.
      try {
        await continueEmbeddingDownload(uid);
      } catch (e) {
        reportError(e, { action: 'backgroundSync_continueEmbeddingDownload' });
      }

      try {
        await reattachOrphanedAnalysis();
      } catch (e) {
        reportError(e, { action: 'backgroundSync_reattachAnalysis' });
      }

      // Защитный обход: найти и поставить в очередь заметки, оставшиеся без облачной копии
      // и очереди (например, созданные в оффлайне или при сбое процесса).
      // RA1-1: по возврату сети порог возраста не нужен — заметка, сохранённая
      // только что без связи, и есть та, которую человек может потерять.
      try {
        await SyncService.sweepOrphanedDocuments(uid, sweepNow ? 0 : undefined);
        await SyncService.syncPending(uid);
      } catch (e) {
        reportError(e, { action: 'backgroundSync_sweepOrphanedDocuments' });
      }

      // Дописать в облако векторы, посчитанные при запертом хранилище.
      // Обращений к ИИ здесь нет — только выгрузка уже посчитанного.
      const { AIEmbeddingService } = await import('../services/AIEmbeddingService');
      await AIEmbeddingService.syncPendingToCloud();

      // Выгрузить накопившиеся в очереди записи 13 хранилищ ИИ (если сейф был заперт)
      const { LocalStoreSyncService } = await import('../../../core/services/LocalStoreSyncService');
      LocalStoreSyncService.retryOversizedRecords();
      await LocalStoreSyncService.flushPending();

      // Повторить накопившиеся удаления анализа заметок в облаке (F-008)
      try {
        const { retryPendingAnalysisDeletes } = await import('../services/pendingAnalysisDeletes');
        await retryPendingAnalysisDeletes(uid);
      } catch (e) {
        reportError(e, { action: 'backgroundSync_retryPendingAnalysisDeletes' });
      }
      await retryLocalPurges(uid);
    } catch (e) {
      reportError(e, { action: 'backgroundSync_pass' });
    } finally {
      runningRef.current = false;
      // BR-10: если во время этого прохода сеть «моргнула» ещё раз — догоняем
      // ссыпом сразу, не дожидаясь опроса. Самопроверка 25.10: когда хук уже
      // размонтирован (человек вышел с экрана), догон запускать нельзя —
      // подписки и таймеры сняты, а проход от этого продолжился бы.
      if (pendingSweepRef.current) {
        pendingSweepRef.current = false;
        if (aliveRef.current) void runPassRef.current?.(true);
      }
    }
  }, []);

  useEffect(() => { runPassRef.current = runPass; }, [runPass]);

  const scheduleIdle = useCallback(() => {
    if (typeof window === 'undefined' || !('requestIdleCallback' in window)) {
      timerRef.current = setTimeout(() => { void runPass(); }, IDLE_TIMEOUT_MS);
      return;
    }
    (window as unknown as { requestIdleCallback: (cb: () => void, opts?: { timeout?: number }) => number })
      .requestIdleCallback(() => { void runPass(); }, { timeout: IDLE_TIMEOUT_MS });
  }, [runPass]);

  useEffect(() => {
    aliveRef.current = true;
    scheduleIdle();

    // Шаг 2 (0.11.33): тычок из Realtime — только на видимой вкладке и за флагом.
    let stopPoke: (() => void) | null = null;
    let pokeStarting = false;
    const startPoke = () => {
      const uid = getCurrentUser()?.uid;
      if (stopPoke || pokeStarting || !uid || !cloudSyncEnabled(uid) || document.hidden) return;
      pokeStarting = true;
      void (async () => {
        try {
          const { syncPokeEnabled } = await import('../../../core/sync/syncFlags');
          if (!(await syncPokeEnabled(uid)) || !aliveRef.current || document.hidden) return;
          const { startSyncPoke } = await import('../../../core/sync/syncPoke');
          // За время импорта экран могли закрыть или свернуть — канал не открываем.
          if (!aliveRef.current || document.hidden || getCurrentUser()?.uid !== uid) return;
          stopPoke = startSyncPoke(uid, () => { void runFast(true); });
        } catch (e) {
          reportError(e, { action: 'backgroundSync_startPoke' }, 'warning');
        } finally {
          pokeStarting = false;
        }
      })();
    };
    const stopPokeNow = () => { stopPoke?.(); stopPoke = null; };
    startPoke();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void runFast(false);
        scheduleIdle();
        startPoke();
        return;
      }
      stopPokeNow();
      const uid = getCurrentUser()?.uid;
      if (uid) void flushOnHide(uid);
    };
    document.addEventListener('visibilitychange', onVisibility);
    const onPageHide = () => {
      const uid = getCurrentUser()?.uid;
      if (uid) void flushOnHide(uid);
    };
    window.addEventListener('pagehide', onPageHide);
    // Тик заодно поднимает канал тычка, если его ещё нет (вход в этой же вкладке).
    fastPollRef.current = setInterval(() => { if (!document.hidden) { void runFast(true); startPoke(); } }, FAST_POLL_MS);

    // RA1-1: сеть вернулась — ссып сразу, а не через опрос 120 с. Без порога
    // возраста: заметка, сохранённая офлайн минуту назад, ещё не «старая».
    const onOnline = () => { void runPass(true); };
    window.addEventListener('online', onOnline);

    pollRef.current = setInterval(scheduleIdle, POLL_INTERVAL_MS);

    return () => {
      aliveRef.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stopPokeNow();
      if (fastPollRef.current) clearInterval(fastPollRef.current);
      window.removeEventListener('online', onOnline);
      if (timerRef.current) clearTimeout(timerRef.current);
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [scheduleIdle, runPass, runFast]);
}
