import { type ReactNode, useEffect } from 'react';
import { differenceInCalendarDays, format } from 'date-fns';
import { useLanguage } from '../../shared/i18n';
import { UserProfile } from '../../types';
import type { AppUser } from '../../core/auth/types';
import { ChevronRight } from 'lucide-react';
import { useUserId } from '../../shared/hooks/useUserId';
import { ProfileHero } from '../../features/profile/components/ProfileHero';
import { KPIStrip } from '../../features/profile/components/KPIStrip';
import { StreakRibbon } from '../../features/profile/components/StreakRibbon';
import { Heatmap } from '../../features/profile/components/Heatmap';
import { HourRhythm } from '../../features/profile/components/HourRhythm';
import { Achievements } from '../../features/profile/components/Achievements';
import { MoodTrend } from '../../features/profile/components/MoodTrend';
import { useNavigate } from 'react-router-dom';
import { MobilePageHeader } from '../../shared/components/MobilePageHeader';
import { DialogueInsights } from '../../features/ai/components/DialogueInsights';
import { LifeStoryTimeline } from '../../features/ai/components/LifeStoryTimeline';
import { CollapsibleSection } from '../../features/profile/components/CollapsibleSection';
import { LoadingSkeleton } from '../../shared/components/LoadingSkeleton';
import { LoadStateView, LoadNotice } from '../../shared/components/LoadStateView';
import { EMPTY_PROFILE_STATS, useProfileStats, type ProfileStatsData } from '../../features/profile/hooks/useProfileStats';
import { useSyncStatus } from '../../core/sync/useSyncStatus';
import { useActivityLogStore } from '../../shared/activity/useActivityLogStore';
import { useEncryptionStore } from '../../core/crypto/useEncryptionStore';
import { startTour } from '../../shared/tourEvent';
import { useVaultPasswordOutOfSync } from '../../core/crypto/useVaultPasswordOutOfSync';
import { useAdminStatus } from '../../features/auth/hooks/useAdminStatus';
import { getDateLocale } from '../../core/utils/dateUtils';
import { syncStatusText } from './syncStatusText';
import { knownData } from '../../shared/loadState';

interface MobileMeScreenProps {
  user: AppUser | null;
  profile: UserProfile | null;
}

/**
 * MR-4: статус вместо плавающих чипов. Раньше «Активность» и «Синхронизация» висели
 * над нижней панелью и перекрывали контент; теперь это строки в «Профиле»,
 * а на вкладке горит точка, когда есть на что посмотреть.
 */
function MobileStatusCard({ uid }: { uid: string | null }) {
  const { t, tp: rawTp } = useLanguage();
  const tp = typeof rawTp === 'function' ? rawTp : ((k: string, count: number) => t(k, { count: String(count) }));
  const navigate = useNavigate();
  const syncStatus = useSyncStatus(uid);
  const entries = useActivityLogStore(st => st.entries);
  const setPanelOpen = useActivityLogStore(st => st.setPanelOpen);
  const unlocked = useEncryptionStore(st => st.isVaultUnlocked);
  // Аудит 03.12 обл. 8 Н-3: «заперт» с точкой — только у включённого сейфа. Гость и
  // аккаунт без сейфа видели предупреждение первой строкой. Тот же разбор, что у
  // ConnectionStatusBanner: флаг лениво поднимается из localStorage.
  const vaultEnabled = useEncryptionStore(st => (uid ? st.encryptionEnabled[uid] : false));
  useEffect(() => {
    if (uid) useEncryptionStore.getState().getEncryptionEnabled(uid);
  }, [uid]);
  // R7F-006: тот же факт, что и плашка в настройках, — строкой в статусе профиля.
  const vaultStale = useVaultPasswordOutOfSync(uid);

  const errorCount = entries.filter(e => e.level === 'error').length;
  const warnCount = entries.filter(e => e.level === 'warning').length;
  const activityText = errorCount > 0 ? tp('activity_errors', errorCount)
    : warnCount > 0 ? tp('activity_warnings', warnCount)
    : t('me_status_quiet');

  const syncText = syncStatusText(syncStatus, t, tp);

  const activityRow: MeRow = { label: t('activity_log_aria'), value: activityText, dot: errorCount + warnCount > 0, danger: errorCount > 0, onTap: () => setPanelOpen(true) };
  // Меню 10.12 (вариант А): у гостя нет облака и сейфа — строки вели к подсказке «войди»
  // (точка вкладки для гостя от синхронизации и так не горит, BottomNav `!isGuest`).
  const rows: MeRow[] = uid === null ? [activityRow] : [
    { label: t('sync_indicator_label'), value: syncText, dot: syncStatus.status !== 'synced' && syncStatus.status !== 'sync_off', onTap: () => void navigate('/settings#sync') },
    activityRow,
    vaultEnabled === true
      ? { label: t('me_status_vault'), value: t(unlocked ? (vaultStale ? 'me_status_vault_stale' : 'me_status_vault_open') : 'me_status_vault_locked'), dot: !unlocked || vaultStale, onTap: () => void navigate('/settings#security') }
      : { label: t('me_status_vault'), value: vaultEnabled === false ? t('me_status_vault_off') : '', dot: false, onTap: () => void navigate('/settings#security') },
  ];
  // SA-25: точка на вкладке «Профиль» ведёт сюда — строки, где что-то не так, идут первыми
  // и говорят словами (13 px, без обрезки), а не 11 px в углу.
  rows.sort((a, b) => Number(!!b.dot) - Number(!!a.dot));

  return <MeRows rows={rows} />;
}

/**
 * Меню 10.12 (вариант А, отчёт Fable REPORT-mobile-menu-fable-2026-12): «Состояние» —
 * только состояние; настройки, знакомство и диагностика — ссылки, им своя группа.
 * Один вход в настройки (язык и «Выйти» живут там), как на десктопе.
 */
function MobileAppCard() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const { isAdmin } = useAdminStatus();
  const rows: MeRow[] = [
    // MF-9: настройки приложения, не панель редактора.
    { label: t('settings_title'), value: '', onTap: () => void navigate('/settings') },
    // TR-6: знакомство можно пройти ещё раз — с любого аккаунта и гостю.
    { label: t('tour_open'), value: '', onTap: startTour },
  ];
  if (isAdmin) rows.push({ label: t('admin_tab_diagnostics'), value: '', onTap: () => void navigate('/diagnostics') });
  return <MeRows rows={rows} />;
}

interface MeRow { label: string; value: string; dot?: boolean; danger?: boolean; onTap: () => void }

function MeRows({ rows }: { rows: MeRow[] }) {
  return (
    <div className="rounded-2xl border border-border-subtle bg-text-main/[0.02] overflow-hidden">
      {rows.map(r => (
        <button
          key={r.label}
          type="button"
          onClick={r.onTap}
          className="w-full min-h-12 py-2 flex items-center gap-3 px-4 text-left border-b border-border-subtle last:border-b-0"
        >
          <span className="flex-1 min-w-0 text-sm text-text-main truncate">{r.label}</span>
          <span
            data-testid={r.dot ? 'status-row-warn' : undefined}
            className={r.dot ? 'max-w-[55%] text-right text-[13px] leading-snug text-text-main/85' : 'text-[11px] text-text-main/60 truncate max-w-[45%]'}
          >
            {r.value}
          </span>
          {/* U-8: цвет по уровню, как бейдж в Sidebar: ошибка — danger. */}
          {r.dot && <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${r.danger ? 'bg-accent-danger' : 'bg-accent-warning'}`} />}
          <ChevronRight size={16} className="shrink-0 text-text-main/60" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

/** MC-7: группа профиля — 13 px подпись и строки под ней. Рамки нет: карточка
 *  в карточке на узком экране превращает список в набор плашек. */
function MeGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h2 className="text-[13px] font-semibold text-text-main/60">{title}</h2>
      {children}
    </section>
  );
}

export function MobileMeScreen({ user, profile }: MobileMeScreenProps) {
  const { t, tp, language } = useLanguage();
  const navigate = useNavigate();
  const userId = useUserId(user);
  const isGuest = !user;

  const statsState = useProfileStats(userId, user);

  const createdDate = user?.metadata?.creationTime ? new Date(user.metadata.creationTime) : null;
  const practiceDays = createdDate ? Math.max(0, differenceInCalendarDays(new Date(), createdDate)) : 0;
  // Н-4 (дейлик 05.12): серия — вычисленная по подходам, не облачная колонка без писателя.
  const streakDays = knownData(statsState)?.streak ?? 0;


  const statsBody = ({ sessions, kpiStats }: ProfileStatsData, notice: ReactNode) => (<>
              {notice}
              {/* 2. KPI Strip (Metrics row) */}
              <KPIStrip stats={kpiStats} />

              {/* 3. Streak Ribbon */}
              <StreakRibbon sessions={sessions} />

              {/* 4. Heatmap Activity — U-27 (решение владельца 2026-10-18): обёртка
                  MeGroup снята, у виджета свой заголовок — как на десктопном
                  `ProfilePage`. */}
              <Heatmap sessions={sessions} />

              {/* 5. Hour Rhythm */}
              <HourRhythm sessions={sessions} />

              {/* 6. Mood Trend */}
              <MoodTrend userId={userId} className="py-4" />

              {/* 7. Achievements — сброс достижений живёт в настройках (MC-7):
                  в профиле он был единственной разрушительной кнопкой. */}
              <Achievements
                stats={kpiStats}
                sessions={sessions}
              />
  </>);

  return (
    <>
      {/* not-a-modal: fullscreen mobile screen */}
      <div className="fixed inset-0 bg-surface-base z-30 flex flex-col pt-0">
      {/* MF-9: шестерни нет — настройки открывает строка «Настройки» ниже. */}
      <MobilePageHeader title={t('nav_profile_short')} />

      {/* Section Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 pb-20">
        {(
          statsState.status === 'loading' ? (
            <div className="space-y-4">
              <LoadingSkeleton lines={3} className="p-4 bg-text-main/[0.03] border border-border-subtle rounded-2xl" />
              <LoadingSkeleton lines={4} className="p-4 bg-text-main/[0.03] border border-border-subtle rounded-2xl" />
              <LoadingSkeleton lines={4} className="p-4 bg-text-main/[0.03] border border-border-subtle rounded-2xl" />
            </div>
          ) : (
            <div className="space-y-5">
              {/* MC-7: шапка без рамки — карточка в карточке съедала ширину и
                  делала экран «набором плашек». */}
              <ProfileHero
                user={user}
                profile={profile}
                isGuest={isGuest}
                streakDays={streakDays}
                onStartSession={() => void navigate('/')}
              />

              {/* MC-7: группы по 13 px вместо mono-uppercase ярлыков. */}
              <MeGroup title={t('me_group_practice')}>
                <div className="flex items-center justify-between gap-3 px-1 py-2.5 text-sm">
                  {practiceDays > 0 && createdDate ? (
                    <>
                      <span className="shrink-0 text-text-main/70">{t('profile_member_since')}</span>
                      <span className="min-w-0 truncate text-right text-text-main/60">
                        {format(createdDate, 'd MMMM', { locale: getDateLocale(language) })} · {practiceDays} {tp('home_streak_days', practiceDays)}
                      </span>
                    </>
                  ) : (
                    <span className="text-text-main/70">{t('me_first_entry_today')}</span>
                  )}
                </div>
                {streakDays > 0 && (
                  <div className="flex items-center justify-between gap-3 px-1 py-2.5 text-sm border-t border-border-subtle">
                    <span className="shrink-0 text-text-main/70">{t('me_streak_row')}</span>
                    <span className="min-w-0 truncate text-right text-text-main/60">
                      {streakDays} {tp('home_streak_days', streakDays)}
                    </span>
                  </div>
                )}
              </MeGroup>

              <MeGroup title={t('me_group_state')}>
                {/* MR-4/MR-5: статусы — строки группы, а не отдельная карточка. */}
                <MobileStatusCard uid={user?.uid ?? null} />
              </MeGroup>

              <MeGroup title={t('me_group_app')}>
                <MobileAppCard />
              </MeGroup>

              {/* DI-6: тот же раздел, что на десктопе, группой экрана «Я». */}
              <DialogueInsights section={content => <MeGroup title={t('profile_sec_dialogue_insights')}>{content}</MeGroup>} />

              {/* Дейлик 19.11 Н-1: сбой чтения — не «0 слов». Разбор веток общий
                  с десктопом (ProfilePage) — LoadStateView. */}
              <LoadStateView
                state={statsState}
                loading={null}
                error={retry => <LoadNotice variant="panel" className="p-6" text={t('profile_load_error')} onRetry={retry} />}
                partial={retry => <LoadNotice variant="row" text={t('profile_cloud_load_error')} onRetry={retry} />}
                // Телефон: пустой аккаунт — те же виджеты с нулями (отдельного экрана «пусто» нет).
                empty={statsBody(EMPTY_PROFILE_STATS, null)}
              >
                {statsBody}
              </LoadStateView>

              {/* Аудит 03.12 обл. 8 Н-1: «История жизни» — как на десктопе (ProfilePage),
                  свёрнута по умолчанию; на телефоне её не было нигде. */}
              <CollapsibleSection title={t('profile_sec_life_story')} storageKey="profile_sec_life_story_v3" defaultOpen={false}>
                <LifeStoryTimeline />
              </CollapsibleSection>
            </div>
          )
        )}
      </div>
    </div>
    </>
  );
}
