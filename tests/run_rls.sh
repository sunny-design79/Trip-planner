#!/bin/sh
# 로컬 PostgreSQL에서 스키마+RLS 검사
su postgres -c "dropdb --if-exists tp; createdb tp" && su postgres -c "psql -q -v ON_ERROR_STOP=1 -d tp -f tests/mock_supabase.sql -f sql/schema.sql -f tests/rls_test.sql" 2>&1 | grep -v "^$\|as_user\|---\|(1 row)\|^ *$\|wal_level\|HINT"
