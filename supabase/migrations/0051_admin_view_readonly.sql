-- 0051_admin_view_readonly.sql — представления public только на чтение для вошедших
-- (аудит безопасности 02.12, C-1, Critical).
--
-- Supabase выдаёт `authenticated` все права на каждый новый объект public, а
-- 0025 отозвала у `admin_users_view` только `public`/`anon`. Представление из одной
-- таблицы — обновляемое и работает с правами владельца (postgres), то есть мимо RLS
-- `public.users`: вставка `role='admin'` через него делала любого вошедшего админом
-- (воспроизведено на базе из миграций; на проде 02.12 права были те же, следов
-- использования нет — админ один). Читать представление по-прежнему может только
-- админ (`where is_admin()` внутри).
--
-- Класс: запись через представление в обход RLS. Ворота — supabase/tests/rls.test.sql
-- (ни у одного представления public у `authenticated` нет ничего, кроме SELECT).
-- Откат: не нужен (клиент в представление не пишет; админка читает).

revoke insert, update, delete, truncate, references, trigger on public.admin_users_view from authenticated;

-- verify: select count(*) as authenticated_write_privs from information_schema.role_table_grants where table_schema = 'public' and table_name = 'admin_users_view' and grantee = 'authenticated' and privilege_type <> 'SELECT';
