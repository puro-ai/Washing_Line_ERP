#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v deno >/dev/null
command -v node >/dev/null

prefix="fgms-password-test-$$"
db="$prefix-db"
auth="$prefix-auth"
rest="$prefix-rest"
docker network create "$prefix" >/dev/null
cleanup() {
  docker rm -fv "$rest" "$auth" "$db" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run -d --name "$db" --network "$prefix" -e POSTGRES_PASSWORD=local-only \
  postgres:17-alpine -c wal_level=logical >/dev/null
for ((attempt=0; attempt<60; attempt++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec "$db" psql -U postgres -c 'create schema auth' >/dev/null

export FGMS_TEST_JWT_SECRET="fgms-disposable-test-$(node -p 'crypto.randomUUID()')"
docker run -d --name "$auth" --network "$prefix" -p 127.0.0.1::9999 \
  -e API_EXTERNAL_URL=http://localhost:9999 -e GOTRUE_SITE_URL=http://localhost:3000 \
  -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e GOTRUE_DB_DRIVER=postgres \
  -e GOTRUE_DB_DATABASE_URL="postgres://postgres:local-only@$db/postgres?search_path=auth&sslmode=disable" \
  -e GOTRUE_DB_NAMESPACE=auth -e GOTRUE_JWT_SECRET="$FGMS_TEST_JWT_SECRET" \
  -e GOTRUE_JWT_ADMIN_ROLES=service_role -e GOTRUE_JWT_AUD=authenticated \
  -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
  -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
  -e GOTRUE_RATE_LIMIT_SIGN_IN_SIGN_UP=100 -e GOTRUE_RATE_LIMIT_TOKEN_REFRESH=100 \
  supabase/gotrue:v2.199.0 >/dev/null
export FGMS_TEST_AUTH_URL="http://$(docker port "$auth" 9999/tcp)"
for ((attempt=0; attempt<60; attempt++)); do
  if curl --noproxy 127.0.0.1 -fsS "$FGMS_TEST_AUTH_URL/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl --noproxy 127.0.0.1 -fsS "$FGMS_TEST_AUTH_URL/health" >/dev/null; then
  docker logs "$auth"
  exit 1
fi
docker exec -i "$db" psql -X -q -v ON_ERROR_STOP=1 -U postgres < tests/password-fixture.sql
docker exec -i "$db" psql -X -q -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/202612070001_password_management.sql

docker run -d --name "$rest" --network "$prefix" -p 127.0.0.1::3000 \
  -e PGRST_DB_URI="postgres://authenticator:local-only@$db/postgres?sslmode=disable" \
  -e PGRST_DB_ANON_ROLE=anon -e PGRST_DB_SCHEMAS=public \
  -e PGRST_JWT_SECRET="$FGMS_TEST_JWT_SECRET" \
  postgrest/postgrest:v14.8 >/dev/null
export FGMS_TEST_REST_URL="http://$(docker port "$rest" 3000/tcp)"
export FGMS_TEST_DB="$db"
for ((attempt=0; attempt<60; attempt++)); do
  if curl --noproxy 127.0.0.1 -sS "$FGMS_TEST_REST_URL/" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl --noproxy 127.0.0.1 -sS "$FGMS_TEST_REST_URL/" >/dev/null; then
  docker logs "$rest"
  exit 1
fi

node --test tests/password-integration.mjs
