import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabase } from '../supabase/client';
import { reportError } from '../../shared/errors/reportError';
import { setAfterCloudWrite } from '../data';

/**
 * Шаг 2 быстрой синхронизации (0.11.33): «тычок» через приватный канал Realtime
 * `sync:<uid>` (политики — 0049). Событие пустое: «что-то изменилось», получатель
 * сам забирает обычным путём, так что шифрование сейфа не задето. Потерянный
 * тычок — не потеря данных: опрос быстрой полосы (15 с) заберёт то же самое.
 * За флагом `sync_poke`; канал открыт только на видимой вкладке.
 */

let channel: RealtimeChannel | null = null;
let lastSent = 0;
const SEND_GAP_MS = 1_000;
// Ревью 0.11.33: несходящееся слияние (A пишет → B сливает и пишет → A…) с тычком
// крутилось бы раз в секунду, а не раз в 120 с. Без действия человека — не больше
// MAX_BURST тычков подряд; дальше устройства догонят друг друга опросом.
const MAX_BURST = 10;
let burst = 0;
let errorReported = false;
export const POKE_FAILED = 'Быстрое обновление между устройствами не подключилось. Синхронизация идёт как обычно, изменения с других устройств придут в течение 15 секунд.';
const resetBurst = () => { burst = 0; };

export function startSyncPoke(uid: string, onPoke: () => void): () => void {
  // Открытие канала — человек вернулся во вкладку: серия начинается заново.
  burst = 0;
  const sb = getSupabase();
  const ch = sb.channel(`sync:${uid}`, { config: { private: true, broadcast: { self: false } } });
  ch.on('broadcast', { event: 'poke' }, () => onPoke());
  // Сбой канала (политики, партиции realtime.messages, CSP) иначе молчал бы: всё
  // шло бы опросом, и проверить тычок было бы нечем. Раз за сессию.
  // Журнал 03.12: обрыв уже подписанного канала (телефон уснул, сеть мигнула) —
  // переподключение, а не сбой настройки; в журнал только «ни разу не подписался».
  let subscribed = false;
  ch.subscribe((status: string, err?: Error) => {
    if (status === 'SUBSCRIBED') subscribed = true;
    if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && !subscribed && !errorReported) {
      errorReported = true;
      // Журнал 04.12: «sync poke channel TIMED_OUT» describeError читал как «Не удалось
      // синхронизировать», а синхронизация шла опросом. Текст здесь, по-русски (describeError
      // его не переводит): правило в describeError раздувало стартовый чанк сверх бюджета.
      reportError(new Error(POKE_FAILED), { action: 'syncPoke_subscribe', status, ...(err ? { cause: err.message } : {}) }, 'warning');
    }
  });
  channel = ch;
  window.addEventListener('keydown', resetBurst);
  window.addEventListener('pointerdown', resetBurst);
  return () => {
    if (channel === ch) channel = null;
    window.removeEventListener('keydown', resetBurst);
    window.removeEventListener('pointerdown', resetBurst);
    void sb.removeChannel(ch);
  };
}

/** После записи в облако: один тычок в секунду, без канала — ничего. */
export function notifyWrite(): void {
  const ch = channel;
  if (!ch) return;
  const now = Date.now();
  if (now - lastSent < SEND_GAP_MS || burst >= MAX_BURST) return;
  lastSent = now;
  burst++;
  void ch.send({ type: 'broadcast', event: 'poke', payload: {} }).catch(() => undefined);
}

// Модуль загружен — записи через DataProvider начинают тыкать (без канала — no-op).
setAfterCloudWrite(notifyWrite);
