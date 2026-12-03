-- 0053_local_store_deletions_perf.sql — журнал удалений ИИ-записей: цена и уборка
-- (хвосты R35-4 аудита 02.12 и подозрение 1 аудита 03.12, обл. 6).
--
-- Было (0052). Триггер на каждое удаление строки проверяет «жива ли запись» через
-- `key like base || '#%'`. Первичный ключ (user_id, store, key) с обычной сортировкой
-- такой префиксный поиск не обслуживает — перебор всех строк стора: массовое
-- удаление (уборка заметки, «Удалить все данные ИИ», удаление аккаунта) — O(n²).
-- Удаление аккаунта (api/account.ts deleteUserRows) стирает local_store_records ДО
-- профиля, поэтому страж «профиля уже нет» не срабатывал: на каждую строку — поиск
-- и вставка отметки, которую тут же уносит каскад. Отметки копились бессрочно.
--
-- Стало.
-- 1. Индекс (user_id, store, key text_pattern_ops) — префиксный LIKE идёт по индексу.
-- 2. Удаление аккаунта помечает транзакцию `jw.account_purge = <uid>`; триггер для
--    этого uid отметок не пишет (set_config(..., true) живёт до конца транзакции).
-- 3. Отметки старше 90 дней снимаются по ходу — при записи новой отметки того же
--    человека (индекс (user_id, stamped_at) из 0052). Устройство, не открывавшееся
--    дольше, удаление старше 90 дней не применит: его копия останется у него, в
--    облако без правки не вернётся (выгрузка идёт только по задаче).
--
-- Порядок: до выкатки клиента 0.11.36 (ворота журнала миграций). Клиент не меняется.
-- Откат: drop index local_store_records_key_pattern; функция — из 0052.

create index if not exists local_store_records_key_pattern
  on public.local_store_records (user_id, store, key text_pattern_ops);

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
    -- Удаление аккаунта (deleteUserRows): отметки не нужны, каскад унесёт и журнал.
    if current_setting('jw.account_purge', true) = old.user_id::text then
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
    delete from public.local_store_deletions
     where user_id = old.user_id and stamped_at < now() - interval '90 days';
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

-- verify: select count(*) as key_pattern_index from pg_indexes where indexname = 'local_store_records_key_pattern';
-- verify: select (pg_get_functiondef('public.track_local_store_deletion()'::regprocedure) like '%jw.account_purge%') as purge_guard;
-- verify: select (pg_get_functiondef('public.track_local_store_deletion()'::regprocedure) like '%90 days%') as old_marks_cleanup;
