-- 0054_ai_wipe_epoch.sql — «Удалить все данные ИИ» доходит до других устройств
-- (подозрение 2 аудита правила 5, 03.12; решение владельца 03.12 — вариант 1).
--
-- Было. Кнопка стирает в облаке сводки и векторы (`ai_summaries`, `ai_embeddings`),
-- но надгробий у этих таблиц нет: другое устройство держит свои копии, ИИ там ими
-- пользуется, а «Синхронизировать данные ИИ» выгружает их обратно — стирание тихо
-- откатывается.
--
-- Стало. Одна отметка на аккаунт — когда данные ИИ стёрты (время сервера, не
-- устройства). Её ставит `mark_ai_wiped()` после облачного стирания; `sync_head`
-- отдаёт её полем `wiped_at`, поэтому быстрая полоса видит смену без лишних
-- запросов. Устройство, увидевшее новую отметку, стирает свои сводки и векторы и
-- перечитывает облако с начала; выгрузка разборов ждёт, пока отметка не сверена.
--
-- Порядок: до выкатки клиента 0.11.36 (ворота журнала миграций). Старый клиент
-- поле `wiped_at` в голове видит как смену отпечатка — один лишний забор.
-- Откат: sync_head из 0052, drop function mark_ai_wiped, drop column ai_wiped_at.

alter table public.users add column if not exists ai_wiped_at timestamptz;

-- Отдаёт ту же запись, что sync_head (jsonb), — клиент сравнивает строки как есть.
create or replace function public.mark_ai_wiped()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  update public.users set ai_wiped_at = now()
   where uid = (select auth.uid())
  returning jsonb_build_object('wiped_at', ai_wiped_at);
$$;
revoke all on function public.mark_ai_wiped() from public, anon;
grant execute on function public.mark_ai_wiped() to authenticated;

create or replace function public.sync_head()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'rev',      (select max(d.rev)        from public.documents d             where d.user_id = (select auth.uid())),
    'docs_at',  (select max(d.updated_at) from public.documents d             where d.user_id = (select auth.uid())),
    'ver_at',   (select max(v.created_at) from public.versions v              where v.user_id = (select auth.uid())),
    'store_at', (select max(r.stamped_at) from public.local_store_records r   where r.user_id = (select auth.uid())),
    'sum_at',   (select max(s.stamped_at) from public.ai_summaries s          where s.user_id = (select auth.uid())),
    'emb_at',   (select max(e.stamped_at) from public.ai_embeddings e         where e.user_id = (select auth.uid())),
    'del_at',   (select max(x.stamped_at) from public.local_store_deletions x where x.user_id = (select auth.uid())),
    'wiped_at', (select u.ai_wiped_at     from public.users u                 where u.uid = (select auth.uid()))
  );
$$;
revoke all on function public.sync_head() from public, anon;
grant execute on function public.sync_head() to authenticated;

-- verify: select count(*) as wiped_col from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'ai_wiped_at';
-- verify: select (pg_get_functiondef('public.sync_head()'::regprocedure) like '%wiped_at%') as head_has_wiped;
-- verify: select has_function_privilege('authenticated', 'public.mark_ai_wiped()', 'execute') as mark_granted;
