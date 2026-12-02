-- 0052_local_store_deletions.sql — удаление ИИ-записи доходит до других устройств
-- (SYS-5, находка стенда SYS-2, 02.12).
--
-- Было. Удаление факта памяти, обещания, собеседника и прочих ИИ-записей стирало
-- строку `local_store_records` насовсем. Забор по курсору видит только изменённые
-- строки, отсутствие — нет (и правильно: «нет в списке» ≠ «удалено»). Удалённое
-- на телефоне жило на ноутбуке, и ИИ там продолжал его видеть.
--
-- Стало. Триггер ведёт журнал «ключ удалён»: строка журнала появляется, когда от
-- записи не осталось ничего (ни базовой строки, ни страниц `key#N`), и исчезает,
-- как только запись с этим ключом снова пишется. Так журнал — источник правды
-- «удалено на сервере», а не догадка по пустому списку: запись, которая живёт
-- страницами (уборка хвоста страниц, переход «страницы → одна строка»), отметки
-- не получает. Ключ с постоянным именем (портрет `singleton`, история по дате)
-- пересоздаётся как раньше — надгробия, блокирующего запись, нет.
-- Диалоги не трогаем: у них своё удаление (head с `deletedAt` + надгробие 0047).
--
-- Клиент читает журнал на заборе с серверной отметкой как у записей, голова
-- `sync_head` получает поле `del_at` — иначе быстрая полоса удаления не заметила
-- бы. Старые клиенты журнал не читают: для них всё как до 0052.
--
-- Порядок: до выкатки клиента 0.11.35 (ворота журнала миграций в deploy.yml).
-- Откат: drop trigger, drop function track_local_store_deletion, drop table
-- local_store_deletions, sync_head из 0049. Клиент 0.11.35 без таблицы получает
-- отказ раздела забора — курсор стоит, задержка, не потеря.

create table if not exists public.local_store_deletions (
  user_id    uuid not null references public.users(uid) on delete cascade,
  store      text not null,
  key        text not null,
  stamped_at timestamptz not null default now(),
  primary key (user_id, store, key)
);
create index if not exists local_store_deletions_user_stamped
  on public.local_store_deletions (user_id, stamped_at);

alter table public.local_store_deletions enable row level security;
revoke all on public.local_store_deletions from public, anon, authenticated;
grant select on public.local_store_deletions to authenticated;
drop policy if exists "local_store_deletions_select_own" on public.local_store_deletions;
create policy "local_store_deletions_select_own"
  on public.local_store_deletions for select
  using (auth.uid() = user_id);

-- Пишет только триггер (от владельца): клиенту журнал только на чтение.
create or replace function public.track_local_store_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base text;
begin
  if tg_op = 'DELETE' then
    if old.store = 'aiDialogues' or old.deleted then
      return old;
    end if;
    base := split_part(old.key, '#', 1);
    -- Запись жива, если осталась базовая строка или хоть одна страница.
    -- ponytail: `_` в ключе — шаблон LIKE; лишнее совпадение даёт «жива» (отметки
    -- нет), то есть ошибается в безопасную сторону.
    if exists (
      select 1 from public.local_store_records r
       where r.user_id = old.user_id and r.store = old.store
         and (r.key = base or r.key like base || '#%')
    ) then
      return old;
    end if;
    -- Удаление аккаунта каскадом: профиля уже нет — журнал не нужен.
    if not exists (select 1 from public.users u where u.uid = old.user_id) then
      return old;
    end if;
    insert into public.local_store_deletions (user_id, store, key)
    values (old.user_id, old.store, base)
    on conflict (user_id, store, key) do update set stamped_at = now();
    return old;
  end if;

  if not new.deleted then
    delete from public.local_store_deletions
     where user_id = new.user_id and store = new.store and key = split_part(new.key, '#', 1);
  end if;
  return new;
end;
$$;
revoke all on function public.track_local_store_deletion() from public, anon, authenticated;

drop trigger if exists local_store_records_track_deletion on public.local_store_records;
create trigger local_store_records_track_deletion
  after insert or update or delete on public.local_store_records
  for each row execute function public.track_local_store_deletion();

-- Голова 0049 + журнал удалений.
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
    'del_at',   (select max(x.stamped_at) from public.local_store_deletions x where x.user_id = (select auth.uid()))
  );
$$;

revoke all on function public.sync_head() from public, anon;
grant execute on function public.sync_head() to authenticated;

-- verify: select count(*) as trigger_present from pg_trigger where tgname = 'local_store_records_track_deletion' and not tgisinternal;
-- verify: select has_table_privilege('authenticated', 'public.local_store_deletions', 'INSERT') as client_can_insert;
-- verify: select (pg_get_functiondef('public.sync_head()'::regprocedure) like '%del_at%') as head_has_del_at;
