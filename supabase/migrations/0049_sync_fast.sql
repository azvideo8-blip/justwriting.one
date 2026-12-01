-- 0049_sync_fast.sql — быстрая синхронизация, шаги 2 и 3 (владелец 30.11:
-- «чтобы всё работало молниеносно»).
--
-- 1. Серверная отметка у разборов и векторов. Забор по курсору фильтровал их по
--    `processed_at` — часам устройства-автора: при отстающих часах строка
--    оказывалась за курсором и ждала суточного полного прохода (класс S0-6).
--    Теперь `stamped_at` ставит сервер, как у local_store_records (0037).
-- 2. `sync_head()` — один запрос «что изменилось»: быстрая полоса клиента раз в
--    15 с спрашивает его вместо пяти отдельных `limit 1`/заборов.
-- 3. Приватный канал Realtime `sync:<uid>` для «тычка»: пустое событие «что-то
--    изменилось», получатель запускает обычный забор. Слушать и слать — только
--    владелец канала. Флаг `sync_poke` — сначала владельцу.
--
-- Прод миграцию применяет владелец/ревьюер руками ДО выкатки клиента 0.11.33:
-- клиент без колонки получает 42703, раздел забора падает, курсор стоит —
-- задержка, не потеря (суточный полный проход забирает без фильтра).
-- Откат: drop trigger/function/policies, колонки можно оставить.

-- 1. Серверная отметка. Старые строки — от их же processed_at (иначе после
--    миграции каждое устройство разом перекачало бы все векторы — десятки МБ).
alter table public.ai_summaries
  add column if not exists stamped_at timestamptz;
update public.ai_summaries
   set stamped_at = coalesce(to_timestamp(processed_at / 1000.0), created_at, now())
 where stamped_at is null;
alter table public.ai_summaries
  alter column stamped_at set default now(),
  alter column stamped_at set not null;

alter table public.ai_embeddings
  add column if not exists stamped_at timestamptz;
update public.ai_embeddings
   set stamped_at = coalesce(to_timestamp(processed_at / 1000.0), now())
 where stamped_at is null;
alter table public.ai_embeddings
  alter column stamped_at set default now(),
  alter column stamped_at set not null;

-- Как 0037: на любом insert/update — серверное now(), клиент не задаёт и не
-- сохраняет прежнюю. `security definer` не нужен — других таблиц не читает.
create or replace function public.stamp_ai_derivative()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.stamped_at := now();
  return new;
end $$;

drop trigger if exists ai_summaries_stamp on public.ai_summaries;
create trigger ai_summaries_stamp
before insert or update on public.ai_summaries
for each row execute function public.stamp_ai_derivative();

drop trigger if exists ai_embeddings_stamp on public.ai_embeddings;
create trigger ai_embeddings_stamp
before insert or update on public.ai_embeddings
for each row execute function public.stamp_ai_derivative();

create index if not exists ai_summaries_user_stamped_idx
  on public.ai_summaries (user_id, stamped_at);
create index if not exists ai_embeddings_user_stamped_idx
  on public.ai_embeddings (user_id, stamped_at);
create index if not exists local_store_records_user_stamped_idx
  on public.local_store_records (user_id, stamped_at);

-- 2. Голова изменений. `security invoker`: читает с правами и RLS вызывающего,
--    чужих строк не видит. Отсутствие строк — null в поле (клиент сравнивает
--    отпечаток целиком: «было null, стало значение» — тоже изменение).
create or replace function public.sync_head()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'rev',      (select max(d.rev)        from public.documents d           where d.user_id = (select auth.uid())),
    'docs_at',  (select max(d.updated_at) from public.documents d           where d.user_id = (select auth.uid())),
    'ver_at',   (select max(v.created_at) from public.versions v            where v.user_id = (select auth.uid())),
    'store_at', (select max(r.stamped_at) from public.local_store_records r where r.user_id = (select auth.uid())),
    'sum_at',   (select max(s.stamped_at) from public.ai_summaries s        where s.user_id = (select auth.uid())),
    'emb_at',   (select max(e.stamped_at) from public.ai_embeddings e       where e.user_id = (select auth.uid()))
  );
$$;

revoke all on function public.sync_head() from public, anon;
grant execute on function public.sync_head() to authenticated;

-- 3. Приватный канал «тычка». Схема realtime есть на проде и в полном Supabase;
--    в голом Postgres CI её нет — там шаг пропускается.
do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice '0049: realtime.messages нет — политики канала пропущены';
    return;
  end if;
  execute 'drop policy if exists sync_poke_own_select on realtime.messages';
  execute 'drop policy if exists sync_poke_own_insert on realtime.messages';
  execute $p$
    create policy sync_poke_own_select on realtime.messages
      for select to authenticated
      using (realtime.messages.extension = 'broadcast'
             and (select realtime.topic()) = 'sync:' || (select auth.uid())::text)
  $p$;
  execute $p$
    create policy sync_poke_own_insert on realtime.messages
      for insert to authenticated
      with check (realtime.messages.extension = 'broadcast'
                  and (select realtime.topic()) = 'sync:' || (select auth.uid())::text)
  $p$;
end $$;

insert into public.feature_flags (name, enabled_for)
values ('sync_poke', 'owner')
on conflict (name) do nothing;
