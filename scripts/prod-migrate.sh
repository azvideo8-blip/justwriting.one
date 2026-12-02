#!/bin/bash
# SYS-4 (02.12): ручная миграция прода одной командой — те же шаги, что 30.11 для 0049:
#   1) дамп базы (pg_dump -Fc, права 600) и проверка, что в нём есть ключевые таблицы;
#   2) миграция + запись в public.applied_migrations одной транзакцией;
#   3) проверочные запросы из строк `-- verify: <SQL>` в самой миграции.
# Запуск — с Mac владельца, по его «го» (supabase/migrations — защищённый путь):
#   bash scripts/prod-migrate.sh --status
#   bash scripts/prod-migrate.sh supabase/migrations/0050_x.sql
#   bash scripts/prod-migrate.sh --drop-backup ~/pre-0050_x-20261202-1200.dump
# Переменные: PROD_SSH (по умолчанию justwriting; пусто — локально), DB_CONTAINER
# (supabase-db). Код выхода — без трубы. Дамп не удаляется сам: только после проверки.
set -euo pipefail

PROD_SSH="${PROD_SSH-justwriting}"
DB_CONTAINER="${DB_CONTAINER:-supabase-db}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

remote() { if [ -n "$PROD_SSH" ]; then ssh -o ConnectTimeout=10 "$PROD_SSH" "$1"; else bash -c "$1"; fi; }
psql_in() { remote "docker exec -i $DB_CONTAINER psql -U postgres -v ON_ERROR_STOP=1 $1"; }

status() {
  local applied
  applied="$(psql_in "-At -c 'select filename from public.applied_migrations order by 1'" < /dev/null)"
  for f in "$ROOT"/supabase/migrations/[0-9]*.sql; do
    local n; n="$(basename "$f")"
    if grep -qx "$n" <<<"$applied"; then echo "applied  $n"; else echo "PENDING  $n"; fi
  done
}

drop_backup() {
  local path="$1"
  case "$path" in *pre-*.dump) ;; *) echo "не похоже на дамп этого скрипта: $path" >&2; exit 2 ;; esac
  remote "ls -l $path && rm -f $path && echo удалён: $path"
}

apply() {
  local file="$1"
  [ -f "$file" ] || { echo "нет файла: $file" >&2; exit 2; }
  local name; name="$(basename "$file")"
  if psql_in "-At -c \"select 1 from public.applied_migrations where filename = '$name'\"" < /dev/null | grep -q 1; then
    echo "уже применена: $name" >&2; exit 3
  fi
  local stamp; stamp="$(date -u +%Y%m%d-%H%M)"
  local dump="~/pre-${name%.sql}-$stamp.dump"
  echo "1/3 дамп → $dump" >&2
  remote "umask 077; docker exec $DB_CONTAINER pg_dump -U postgres -Fc postgres > $dump && ls -l $dump"
  local tables
  tables="$(remote "docker exec -i $DB_CONTAINER pg_restore -l < $dump | grep -cE 'TABLE DATA public (documents|versions|local_store_records)'")"
  if [ "${tables:-0}" -lt 3 ]; then echo "дамп неполный ($tables из 3 таблиц) — миграцию не применяю" >&2; exit 4; fi
  echo "2/3 миграция $name (одна транзакция, с записью в applied_migrations)" >&2
  { cat "$file"; printf "\ninsert into public.applied_migrations (filename) values ('%s');\n" "$name"; } \
    | psql_in "--single-transaction -q -f -"
  echo "3/3 проверка" >&2
  local n=0
  while IFS= read -r q; do
    n=$((n + 1))
    echo "-- $q"
    printf '%s\n' "$q" | psql_in "-At -f -"
  done < <(sed -n 's/^-- verify: //p' "$file")
  [ "$n" -gt 0 ] || echo "(в миграции нет строк «-- verify:» — проверь руками)" >&2
  echo "готово. Дамп оставлен: $dump — удалить после проверки: bash scripts/prod-migrate.sh --drop-backup $dump" >&2
}

case "${1:-}" in
  --status) status ;;
  --drop-backup) drop_backup "${2:?путь дампа}" ;;
  ''|-h|--help) sed -n '2,13p' "$0" ;;
  *) apply "$1" ;;
esac
