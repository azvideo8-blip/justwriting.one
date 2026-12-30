import { useCallback, useEffect, useState } from 'react';
import { useSpeechInput, type SpeechSessionMeta } from '../../../shared/hooks/useSpeechInput';
import { localAsrEnabled } from '../../../core/sync/syncFlags';
import { useConfirmDialog } from '../../../shared/components/ConfirmDialog';
import { useLanguage } from '../../../shared/i18n';
import { useAuthStatus } from '../../../app/useAuthStatus';
import { useEncryptionStore } from '../../../core/crypto/useEncryptionStore';
import { STORAGE_KEYS } from '../../../shared/constants/storageKeys';

interface UseGuardedSpeechInputProps {
  onSessionEnd: (fullText: string, meta?: SpeechSessionMeta) => void;
  onError?: ((error: string) => void) | undefined;
  onUnmountText?: ((fullText: string) => void) | undefined;
  /** 'chat' — диктовка в поле разговора с ИИ: пунктуации нет, текст уходит к ИИ
   *  только по «Отправить»; предупреждение и отметка «видел» — свои. */
  variant?: DictationVariant | undefined;
}

export type DictationVariant = 'note' | 'chat';

export function useGuardedSpeechInput({ onSessionEnd, onError, onUnmountText, variant = 'note' }: UseGuardedSpeechInputProps) {
  const { user } = useAuthStatus();
  const uid = user?.uid;
  // Ответ флага привязан к uid: после смены аккаунта чужой ответ не действует.
  const [flag, setFlag] = useState<{ uid: string; on: boolean } | null>(null);
  useEffect(() => {
    if (!uid) return;
    let live = true;
    void localAsrEnabled(uid).then(on => { if (live) setFlag({ uid, on }); });
    return () => { live = false; };
  }, [uid]);
  const localWanted = !!uid && flag?.uid === uid && flag.on;
  const { isListening, liveText, interimText, startListening, stopListening, cancel, hasSupport, localEngine } = useSpeechInput({ onSessionEnd, onError, onUnmountText, localEngine: localWanted });
  const { confirm } = useConfirmDialog();
  const { t } = useLanguage();

  const isVaultActive = user ? useEncryptionStore.getState().getEncryptionEnabled(user.uid) : false;

  /** MF-5: `noticeHandled` — предупреждение уже показал лист на телефоне, и
   *  нажатие «Записать» — это и есть согласие. Старт идёт в том же такте, без
   *  await до startListening: иначе iOS не даёт микрофон. */
  /** `local` — какой движок описывал показанный лист. Не тот, что стартует сейчас, —
   *  лист не считается: идёт обычное предупреждение (аудит безопасности 30.12). */
  const toggleListening = useCallback(async (opts?: { noticeHandled?: boolean; local?: boolean }) => {
    if (isListening) {
      stopListening();
      return;
    }
    if (opts?.noticeHandled && opts.local === localEngine) {
      markDictationNoticeSeen(user?.uid ?? null, variant, localEngine);
      startListening();
      return;
    }

    const isVault = user ? useEncryptionStore.getState().getEncryptionEnabled(user.uid) : false;
    // D-5: предупреждение переписано (текст диктовки уходит в ИИ-сервис за знаками
    // препинания), поэтому оно показывается ещё раз тем, кто видел только v1.
    // R7F-015: отметка принадлежит аккаунту. Гость живёт под гостевым ключом:
    // он не «другой зарегистрированный аккаунт», и подметание при выходе его
    // стирает (LS-6).
    const noticeUid = user?.uid ?? 'guest';
    const noticeSeen = typeof localStorage !== 'undefined' && noticeSeenFor(noticeUid, variant, localEngine);
    const chat = variant === 'chat';

    // Звук не покидает устройство: текст сейфа «в открытом виде, вне сейфа» про
    // локальный движок неправда — у обоих случаев один текст.
    const localDesc = chat ? 'voice_confirm_desc_chat_local' : 'voice_confirm_desc_local';
    if (isVault) {
      const ok = await confirm({
        title: t('voice_confirm_title'),
        message: t(localEngine ? localDesc : chat ? 'voice_confirm_vault_desc_chat' : 'voice_confirm_vault_desc'),
        confirmLabel: t('voice_confirm_continue'),
        cancelLabel: t('common_cancel'),
      });
      if (!ok) return;
    } else if (!noticeSeen) {
      const ok = await confirm({
        title: t('voice_confirm_title'),
        message: t(localEngine ? localDesc : chat ? 'voice_confirm_desc_chat' : 'voice_confirm_desc'),
        confirmLabel: t('voice_confirm_ok'),
        cancelLabel: t('common_cancel'),
      });
      if (!ok) return;
      markDictationNoticeSeen(user?.uid ?? null, variant, localEngine);
    }

    startListening();
  }, [confirm, isListening, localEngine, startListening, stopListening, t, user, variant]);

  return {
    isListening,
    liveText,
    interimText,
    toggleListening,
    startListening,
    stopListening,
    cancel,
    hasSupport,
    isVaultActive,
    localEngine,
  };
}

/** Полное предупреждение (V2, с пунктуацией) покрывает и чат; чатовое — только чат.
 *  Облачное покрывает локальное; локальное — только локальное. */
function noticeSeenFor(uid: string, variant: DictationVariant, local = false): boolean {
  if (localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_V2(uid)) === '1') return true;
  if (local && localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_LOCAL(uid)) === '1') return true;
  return variant === 'chat' && localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_CHAT(uid)) === '1';
}

function markDictationNoticeSeen(uid: string | null, variant: DictationVariant, local: boolean): void {
  try {
    if (local) {
      localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_LOCAL(uid ?? 'guest'), '1');
      return;
    }
    if (variant === 'chat') {
      localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_CHAT(uid ?? 'guest'), '1');
      return;
    }
    // v1 остаётся записанным на устройстве: откат на предыдущую сборку не должен
    // снова показывать старое предупреждение человеку, который уже согласился.
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN, '1');
    localStorage.setItem(STORAGE_KEYS.DICTATION_NOTICE_SEEN_V2(uid ?? 'guest'), '1');
  } catch {
    // намеренно: приватный режим и переполнение квоты — согласие от этого не
    // отзывается, предупреждение просто будет показано снова.
  }
}

/** MF-5: показывать ли лист «Голосовой ввод» перед записью на телефоне. С сейфом —
 *  всегда и без галочки; приватную часть — хотя бы раз (V2); дальше — пока не
 *  отмечено «Больше не показывать» этим человеком. */
export function voiceNoticeDecision(uid: string | null, vault: boolean, variant: DictationVariant = 'note', local = false): 'vault' | 'sheet' | 'start' {
  if (vault) return 'vault';
  try {
    if (!uid || !noticeSeenFor(uid, variant, local)) return 'sheet';
    if (local && localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_DISMISSED_LOCAL(uid)) === '1') return 'start';
    if (localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_DISMISSED(uid)) === '1') return 'start';
    if (variant === 'chat' && localStorage.getItem(STORAGE_KEYS.DICTATION_NOTICE_DISMISSED_CHAT(uid)) === '1') return 'start';
  } catch {
    // приватный режим: лист показывается, запись не ломается
  }
  return 'sheet';
}

export function dismissVoiceNotice(uid: string | null, variant: DictationVariant = 'note', local = false): void {
  if (!uid) return;
  const key = local ? STORAGE_KEYS.DICTATION_NOTICE_DISMISSED_LOCAL(uid)
    : variant === 'chat' ? STORAGE_KEYS.DICTATION_NOTICE_DISMISSED_CHAT(uid) : STORAGE_KEYS.DICTATION_NOTICE_DISMISSED(uid);
  try { localStorage.setItem(key, '1'); } catch { /* приватный режим */ }
}
