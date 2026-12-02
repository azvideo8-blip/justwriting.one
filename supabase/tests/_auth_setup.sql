-- _auth_setup.sql — Minimal auth schema for local RLS testing.
-- Provides auth.users table and auth.uid()/auth.role() functions
-- that mirror Supabase's behavior.
--
-- auth.uid() returns uuid.

create schema if not exists auth;

create table if not exists auth.users (
  id    uuid primary key,
  email text not null
);

create table if not exists auth.audit_log_entries (
  instance_id uuid,
  id          uuid not null primary key,
  payload     jsonb,
  created_at  timestamptz default now(),
  ip_address  varchar(64) default ''::character varying not null
);

create or replace function auth.uid()
returns uuid as $$
  select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
$$ language sql stable;

create or replace function auth.role()
returns text as $$
  select coalesce(current_setting('role', true), 'anon');
$$ language sql stable;

-- The 'authenticated' role is needed by SET role = 'authenticated'.
-- In Supabase this role exists by default; here we create it manually.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
END $$;

-- Grant usage so SET role works.
GRANT USAGE ON SCHEMA public TO authenticated;
-- Как на Supabase: функции с правами вызывающего (sync_head, 0049) зовут auth.uid().
GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
-- M1 (пентест 02.12): как на Supabase — anon получает все права на каждую новую
-- таблицу. Без этой строки проверка «у anon нет прав» в CI была вакуумной.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon;
