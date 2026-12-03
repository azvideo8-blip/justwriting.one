-- local_store_deletions.test.sql — журнал удалений ИИ-записей (SYS-5, миграция 0052).
--
-- Запуск (миграции уже применены):
--   docker exec -i <база> psql -U postgres -v ON_ERROR_STOP=1 -q < supabase/tests/local_store_deletions.test.sql
-- Подключён в CI: job `rls` (ci.yml), шаг общего потока.
--
-- Проверяется:
--   1. Удалённая запись получает отметку; запись с тем же ключом снова — отметки нет.
--   2. Запись страницами: пока жива хоть одна страница — отметки нет; последняя
--      ушла — отметка на базовый ключ. Уборка базовой строки при живых страницах
--      (переход «страницы → одна строка») отметки не ставит.
--   3. Диалоги — не сюда (своё удаление).
--   4. Клиент журнал только читает, своё; чужое не видит.
--   5. sync_head отдаёт del_at и двигает его удалением.
--   6. Удаление аккаунта уносит журнал.
--   7. (0053) Удаление аккаунта с пометкой транзакции — отметок нет вовсе; отметки
--      старше 90 дней снимаются при новой; префиксный индекс есть.
--   8. (0054) mark_ai_wiped ставит отметку стирания только себе, sync_head отдаёт её
--      полем wiped_at той же строкой, что вернула mark_ai_wiped; anon её не вызовет.

\set ON_ERROR_STOP on

select set_config('request.jwt.claims', '{}', false);

do $$
declare
  ua constant uuid := '00000000-0000-0000-0000-000000000d51';
  ub constant uuid := '00000000-0000-0000-0000-000000000d52';
begin
  delete from public.local_store_records where user_id in (ua, ub);
  delete from public.users where uid in (ua, ub);
  insert into public.users (uid, email, nickname, role) values
    (ua, 'lsd-a@test.local', 'LSD A', 'user'),
    (ub, 'lsd-b@test.local', 'LSD B', 'user');
end $$;

SET request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000d51"}';
SET role = 'authenticated';

DO $$
declare
  ua constant uuid := '00000000-0000-0000-0000-000000000d51';
  n int;
  h1 jsonb;
  h2 jsonb;
  denied boolean := false;
begin
  -- 1. Удаление → отметка; запись снова → отметки нет.
  insert into public.local_store_records (user_id, store, key, payload) values (ua, 'aiChatMemory', 'm1', '{"v":1}');
  h1 := public.sync_head();
  delete from public.local_store_records where user_id = ua and store = 'aiChatMemory' and key = 'm1';
  select count(*) into n from public.local_store_deletions where store = 'aiChatMemory' and key = 'm1';
  if n <> 1 then raise exception 'FAIL: 1: нет отметки удаления m1 (%)', n; end if;
  h2 := public.sync_head();
  if h2->>'del_at' is null or h2 = h1 then raise exception 'FAIL: 5: sync_head не сдвинулся удалением (% → %)', h1, h2; end if;
  insert into public.local_store_records (user_id, store, key, payload) values (ua, 'aiChatMemory', 'm1', '{"v":2}');
  select count(*) into n from public.local_store_deletions where store = 'aiChatMemory' and key = 'm1';
  if n <> 0 then raise exception 'FAIL: 1: отметка осталась после повторной записи m1'; end if;

  -- 2. Страницы.
  insert into public.local_store_records (user_id, store, key, payload) values
    (ua, 'lifeStory', 'big#0', '{"p":0}'), (ua, 'lifeStory', 'big#1', '{"p":1}');
  delete from public.local_store_records where user_id = ua and store = 'lifeStory' and key = 'big#1';
  select count(*) into n from public.local_store_deletions where store = 'lifeStory' and key = 'big';
  if n <> 0 then raise exception 'FAIL: 2: отметка при живой странице big#0'; end if;
  delete from public.local_store_records where user_id = ua and store = 'lifeStory' and key like 'big#%';
  select count(*) into n from public.local_store_deletions where store = 'lifeStory' and key = 'big';
  if n <> 1 then raise exception 'FAIL: 2: нет отметки после последней страницы big'; end if;

  insert into public.local_store_records (user_id, store, key, payload) values
    (ua, 'lifeStory', 'p', '{"old":1}'), (ua, 'lifeStory', 'p#0', '{"p":0}');
  delete from public.local_store_records where user_id = ua and store = 'lifeStory' and key = 'p';
  select count(*) into n from public.local_store_deletions where store = 'lifeStory' and key = 'p';
  if n <> 0 then raise exception 'FAIL: 2: уборка базовой строки при живых страницах дала отметку'; end if;

  -- 3. Диалоги — без отметок.
  insert into public.local_store_records (user_id, store, key, payload) values (ua, 'aiDialogues', 'd1', '{"v":1}');
  delete from public.local_store_records where user_id = ua and store = 'aiDialogues' and key = 'd1';
  select count(*) into n from public.local_store_deletions where store = 'aiDialogues';
  if n <> 0 then raise exception 'FAIL: 3: отметка у диалога'; end if;

  -- 4. Писать в журнал клиенту нельзя.
  begin
    insert into public.local_store_deletions (user_id, store, key) values (ua, 'aiChatMemory', 'forged');
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: 4: клиент записал в журнал удалений'; end if;
end $$;

-- 4. Чужое не видно.
SET request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000d52"}';
DO $$
declare n int;
begin
  select count(*) into n from public.local_store_deletions;
  if n <> 0 then raise exception 'FAIL: 4: B видит % отметок A', n; end if;
end $$;

RESET role;
RESET request.jwt.claims;

-- 6. Удаление аккаунта (как api/account.ts: записи, потом профиль) уносит журнал.
DO $$
declare
  ua constant uuid := '00000000-0000-0000-0000-000000000d51';
  ub constant uuid := '00000000-0000-0000-0000-000000000d52';
  n int;
begin
  delete from public.local_store_records where user_id in (ua, ub);
  delete from public.users where uid in (ua, ub);
  select count(*) into n from public.local_store_deletions where user_id in (ua, ub);
  if n <> 0 then raise exception 'FAIL: 6: журнал пережил удаление аккаунта (%)', n; end if;
end $$;

-- 7. 0053: пометка транзакции и уборка старых отметок.
DO $$
declare
  uc constant uuid := '00000000-0000-0000-0000-000000000d53';
  n int;
begin
  delete from public.users where uid = uc;
  insert into public.users (uid, email, nickname, role) values (uc, 'lsd-c@test.local', 'LSD C', 'user');
  insert into public.local_store_records (user_id, store, key, payload) values
    (uc, 'aiChatMemory', 'a', '{}'), (uc, 'aiChatMemory', 'b', '{}');
  -- Удаление аккаунта как deleteUserRows: пометка, записи, профиль — в одной транзакции.
  perform set_config('jw.account_purge', uc::text, true);
  delete from public.local_store_records where user_id = uc;
  select count(*) into n from public.local_store_deletions where user_id = uc;
  if n <> 0 then raise exception 'FAIL: 7: при удалении аккаунта триггер писал отметки (%)', n; end if;
  perform set_config('jw.account_purge', '', true);

  -- Старая отметка (91 день) уходит, когда встаёт новая.
  insert into public.local_store_deletions (user_id, store, key, stamped_at)
    values (uc, 'aiChatMemory', 'stale', now() - interval '91 days');
  insert into public.local_store_records (user_id, store, key, payload) values (uc, 'aiChatMemory', 'c', '{}');
  delete from public.local_store_records where user_id = uc and key = 'c';
  select count(*) into n from public.local_store_deletions where user_id = uc and key = 'stale';
  if n <> 0 then raise exception 'FAIL: 7: отметка старше 90 дней не убрана'; end if;
  select count(*) into n from public.local_store_deletions where user_id = uc and key = 'c';
  if n <> 1 then raise exception 'FAIL: 7: новая отметка не встала'; end if;

  select count(*) into n from pg_indexes where indexname = 'local_store_records_key_pattern';
  if n <> 1 then raise exception 'FAIL: 7: нет префиксного индекса'; end if;
  delete from public.users where uid = uc;
end $$;

-- 8. 0054: отметка «данные ИИ стёрты».
DO $$
declare
  ue constant uuid := '00000000-0000-0000-0000-000000000d54';
  uf constant uuid := '00000000-0000-0000-0000-000000000d55';
begin
  delete from public.users where uid in (ue, uf);
  insert into public.users (uid, email, nickname, role) values
    (ue, 'wipe-e@test.local', 'W E', 'user'), (uf, 'wipe-f@test.local', 'W F', 'user');
end $$;
SET request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000d54"}';
SET role = 'authenticated';
DO $$
declare
  h0 jsonb; m jsonb; h1 jsonb;
begin
  h0 := public.sync_head();
  if h0 ? 'wiped_at' is not true or h0->>'wiped_at' is not null then raise exception 'FAIL: 8: до стирания wiped_at должен быть null (%)', h0; end if;
  m := public.mark_ai_wiped();
  if m->>'wiped_at' is null then raise exception 'FAIL: 8: mark_ai_wiped ничего не вернул'; end if;
  h1 := public.sync_head();
  if h1->'wiped_at' is distinct from m->'wiped_at' then raise exception 'FAIL: 8: голова (%) и отметка (%) расходятся', h1->'wiped_at', m->'wiped_at'; end if;
end $$;
RESET role;
RESET request.jwt.claims;
DO $$
declare n int;
begin
  select count(*) into n from public.users where uid = '00000000-0000-0000-0000-000000000d55' and ai_wiped_at is not null;
  if n <> 0 then raise exception 'FAIL: 8: отметка встала чужому аккаунту'; end if;
  if has_function_privilege('anon', 'public.mark_ai_wiped()', 'execute') then raise exception 'FAIL: 8: anon может вызвать mark_ai_wiped'; end if;
  delete from public.users where uid in ('00000000-0000-0000-0000-000000000d54', '00000000-0000-0000-0000-000000000d55');
end $$;

select 'local_store_deletions: все проверки прошли';
