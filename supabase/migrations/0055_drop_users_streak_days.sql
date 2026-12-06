-- 0055_drop_users_streak_days.sql — убрать колонку `users.streak_days` (решение владельца 05.12).
--
-- Было. Колонку не пишет никто (дейлик 05.12, правило 3, Н-4): клиент считает серию
-- сам по подходам, а `streak_days` оставалась нулём или замёршим числом старого
-- клиента и уезжала в админский список. С 0.11.41 клиент её не читает (поле снято с
-- `UserProfile`, карты полей и `ADMIN_USER_COLUMNS`); старые клиенты читают `users`
-- через `select('*')` и в колонку не пишут (`updateProfile` шлёт только переданные поля).
--
-- `admin_users_view` (0025) выбирает колонку поимённо — без пересоздания `drop column`
-- не пройдёт. `create or replace view` колонку убрать не умеет, поэтому представление
-- пересоздаётся. Supabase выдаёт `authenticated` все права на новый объект public
-- (класс 0051: запись через представление мимо RLS) — права ставятся заново: только
-- SELECT у `authenticated`, ничего у `public`/`anon`.
--
-- Админка 0.11.40 и старше выбирала из представления `streak_days` поимённо — у такой
-- вкладки список пользователей не загрузится до перезагрузки (админ один, прод уже 0.11.41).
-- Откат: колонка — `alter table public.users add column streak_days integer default 0`
-- (значения — из дампа prod-migrate.sh), представление — тело из 0025 + права из 0025/0051.

drop view if exists public.admin_users_view;

create view public.admin_users_view
with (security_barrier = true)
as
select
  uid,
  email,
  nickname,
  role,
  created_at,
  _encrypted,
  labels,
  earned_achievements,
  total_word_count,
  sessions_count,
  total_duration,
  avg_wpm,
  avg_session_words,
  privacy_accepted_at,
  privacy_version,
  ai_consent_at,
  ai_consent_version,
  indexing_consent_at,
  indexing_consent_version
from public.users
where public.is_admin();

revoke all on public.admin_users_view from public, anon, authenticated;
grant select on public.admin_users_view to authenticated;

alter table public.users drop column if exists streak_days;

-- verify: select count(*) as streak_days_left from information_schema.columns where table_schema = 'public' and table_name in ('users', 'admin_users_view') and column_name = 'streak_days';
-- verify: select count(*) as admin_view_columns from information_schema.columns where table_schema = 'public' and table_name = 'admin_users_view';
-- verify: select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) as admin_view_grants from information_schema.role_table_grants where table_schema = 'public' and table_name = 'admin_users_view';
