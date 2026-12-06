-- Права, которые миграции выставляют явно. Восстановление идёт с
-- --no-privileges (RESTORE.md): гранты приложения возвращает ALTER DEFAULT
-- PRIVILEGES образа Supabase — и вместе с ними возвращает то, что миграции
-- отозвали. Drill 2026-10-01 покраснел ровно на этом: после восстановления
-- anon/authenticated снова получили все права на четыре служебные таблицы
-- (0034), а функции из 0017/0020/0033 — EXECUTE для PUBLIC.
--
-- Применять сразу после pg_restore, от supabase_admin (владельца объектов
-- после --no-owner). Список держит scripts/__tests__/postRestoreGrants.test.ts:
-- каждый grant/revoke из supabase/migrations обязан быть здесь.

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;
revoke all on function public.increment_document_sessions(text, integer) from public, anon;
grant execute on function public.increment_document_sessions(text, integer) to authenticated;
-- 0039 (V-5): счётчики сессий. Без этих строк восстановление возвращает EXECUTE
-- для PUBLIC, и чужой rpc считает чужие заметки.
revoke all on function public.sync_document_stats(text, bigint, bigint) from public, anon;
grant execute on function public.sync_document_stats(text, bigint, bigint) to authenticated;
-- 0041 (MB-1): право на мобильный макет. Функция security definer читает
-- service_accounts (0040, deny-all для клиентов) от имени владельца; если
-- восстановление вернёт ей EXECUTE для PUBLIC, спросить чужое право сможет и
-- аноним, а это уже не «boolean про себя».
revoke all on function public.mobile_layout_allowed() from public, anon;
grant execute on function public.mobile_layout_allowed() to authenticated;
revoke all on public.admin_users_view from public, anon;
-- 0055: представление пересоздано без streak_days; образ выдаёт authenticated всё —
-- снять и оставить только чтение (строка ниже).
revoke all on public.admin_users_view from public, anon, authenticated;
grant select on public.admin_users_view to authenticated;
revoke all on public.applied_migrations from authenticated, anon;
revoke all on public.ai_global_daily from authenticated, anon;
revoke all on public.ai_cooldown from authenticated, anon;
revoke all on public.service_accounts from authenticated, anon;
-- 0045 (SYNC1): номер строки выдаёт security definer-функция; клиенту
-- последовательность не нужна. Восстановление возвращает USAGE из default
-- privileges образа — отзываем снова, иначе клиент сможет жечь номера.
-- S1-15: дамп, снятый до 0045, последовательности не содержит — безусловный
-- revoke ронял бы весь файл с ON_ERROR_STOP=1. Страж — psql \if; строка
-- revoke остаётся дословной (её держит postRestoreGrants.test.ts).
select to_regclass('public.sync_rev_seq') is not null as has_sync_rev_seq \gset
\if :has_sync_rev_seq
revoke all on sequence public.sync_rev_seq from public, anon, authenticated;
\endif
-- 0046 (RP-3): флаги читает только функция от имени владельца; таблица для
-- клиентов закрыта. Дамп до 0046 таблицы не содержит — тот же страж \if.
select to_regclass('public.feature_flags') is not null as has_feature_flags \gset
\if :has_feature_flags
revoke all on public.feature_flags from public, anon, authenticated;
revoke all on function public.feature_enabled(text) from public, anon;
grant execute on function public.feature_enabled(text) to authenticated;
\endif
-- 0047 (SYNC2): ключи повтора прибавок пишет только sync_push; функцию исполняет
-- только вошедший. Дамп до 0047 таблицы не содержит — тот же страж \if.
select to_regclass('public.sync_op_keys') is not null as has_sync_op_keys \gset
\if :has_sync_op_keys
revoke all on public.sync_op_keys from public, anon, authenticated;
revoke all on function public.sync_push(jsonb) from public, anon;
grant execute on function public.sync_push(jsonb) to authenticated;
\endif

-- 0049: голова изменений — только вошедшим, своё по RLS. Дамп до 0049 функции не
-- содержит — свой страж \if.
select to_regprocedure('public.sync_head()') is not null as has_sync_head \gset
\if :has_sync_head
revoke all on function public.sync_head() from public, anon;
grant execute on function public.sync_head() to authenticated;
\endif

-- 0051 (аудит 02.12, C-1): представление админки — только чтение для вошедших.
revoke insert, update, delete, truncate, references, trigger on public.admin_users_view from authenticated;
-- 0052 (SYS-5): журнал удалений клиенту только на чтение, триггер — от владельца.
-- Дамп до 0052 таблицы не содержит — свой страж \if.
select to_regclass('public.local_store_deletions') is not null as has_store_deletions \gset
\if :has_store_deletions
revoke all on public.local_store_deletions from public, anon, authenticated;
grant select on public.local_store_deletions to authenticated;
revoke all on function public.track_local_store_deletion() from public, anon, authenticated;
\endif

-- 0054: отметка «данные ИИ стёрты» — только вошедшим, свою строку. Дамп до 0054
-- функции не содержит — свой страж \if.
select to_regprocedure('public.mark_ai_wiped()') is not null as has_mark_ai_wiped \gset
\if :has_mark_ai_wiped
revoke all on function public.mark_ai_wiped() from public, anon;
grant execute on function public.mark_ai_wiped() to authenticated;
\endif

-- 0050 (пентест 02.12, M1): у anon нет прав на таблицы public. Свежий образ
-- Supabase выдаёт их по умолчанию — восстановление без этих строк вернуло бы
-- анониму все 13 таблиц. Стоит последним: снимает и то, что выдали строки выше.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;
