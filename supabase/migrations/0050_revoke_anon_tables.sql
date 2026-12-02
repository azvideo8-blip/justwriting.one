-- 0050_revoke_anon_tables.sql — у анонима нет прав ни на одну таблицу public
-- (пентест 02.12, M1).
--
-- Supabase по умолчанию выдаёт роли anon ВСЕ права на каждую новую таблицу
-- схемы public (pg_default_acl для postgres и supabase_admin). На проде 02.12 у
-- anon было 13 таблиц: users, documents, versions, drafts, local_store_records,
-- ai_* и др. Чужое не читалось только потому, что RLS режет строки, — одна
-- будущая политика с `using (true)` или `or`-веткой открыла бы таблицу без входа.
-- Клиент и API анонимом таблиц не читают: гость работает локально, API ходит
-- под postgres, вход — через GoTrue.
--
-- Правка класса: снимается и правило по умолчанию для владельца миграций
-- (postgres), иначе следующая таблица снова получила бы права. Ворота:
-- supabase/tests/rls.test.sql (ни одной таблицы с правом anon) и
-- src/test/anonGrantsGate.test.ts (ни одна миграция не выдаёт anon прав).
--
-- Таблицы, которые создаёт supabase_admin (служебные схемы Supabase), здесь не
-- трогаем: в public он таблиц не заводит.
-- Откат: `grant all on all tables in schema public to anon;` и
-- `alter default privileges for role postgres in schema public grant all on tables to anon;`.

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public revoke all on sequences from anon;

-- verify: select count(*) as anon_table_grants from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public';
-- verify: select count(*) as anon_default_acl from pg_default_acl d where d.defaclnamespace = 'public'::regnamespace and pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclobjtype in ('r', 'S') and exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 'anon'::regrole);
