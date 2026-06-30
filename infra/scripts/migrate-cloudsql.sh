#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# Run migrations (or the seed) against a Cloud SQL instance THROUGH the Cloud SQL
# Auth Proxy, using the generated app-role password stored in Secret Manager.
#
# This is the local/CI counterpart to the Cloud Run connector: it opens a short-
# lived authenticated tunnel on 127.0.0.1:5432, points DATABASE_URL at it, runs
# the requested action, then tears the tunnel down.
#
# Usage:
#   infra/scripts/migrate-cloudsql.sh migrate   # prisma migrate deploy + RLS SQL
#   infra/scripts/migrate-cloudsql.sh seed      # prisma seed
#
# Required env:
#   GCP_PROJECT_ID                 GCP project id
#   INSTANCE_CONNECTION_NAME       PROJECT:REGION:INSTANCE (terraform output
#                                  `instance_connection_name`)
# Optional env:
#   DB_PASSWORD_SECRET             Secret Manager secret holding the app-role
#                                  password (default: bls-app-db-password)
#   DB_NAME                        database name (default: bls)
#   DB_USER                        database user (default: bls_app)
#   PROXY_PORT                     local proxy port (default: 5432)
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail

ACTION="${1:-migrate}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

: "${GCP_PROJECT_ID:?Set GCP_PROJECT_ID}"
: "${INSTANCE_CONNECTION_NAME:?Set INSTANCE_CONNECTION_NAME (PROJECT:REGION:INSTANCE)}"
DB_PASSWORD_SECRET="${DB_PASSWORD_SECRET:-bls-app-db-password}"
DB_NAME="${DB_NAME:-bls}"
DB_USER="${DB_USER:-bls_app}"
PROXY_PORT="${PROXY_PORT:-5432}"

# Locate a Cloud SQL Auth Proxy binary (v2 `cloud-sql-proxy` or v1 `cloud_sql_proxy`).
PROXY_BIN=""
if command -v cloud-sql-proxy >/dev/null 2>&1; then
  PROXY_BIN="cloud-sql-proxy"
elif command -v cloud_sql_proxy >/dev/null 2>&1; then
  PROXY_BIN="cloud_sql_proxy"
else
  echo "ERROR: Cloud SQL Auth Proxy not found on PATH." >&2
  echo "Install it: https://cloud.google.com/sql/docs/postgres/connect-auth-proxy" >&2
  exit 1
fi

for tool in gcloud pnpm; do
  command -v "${tool}" >/dev/null 2>&1 || { echo "ERROR: '${tool}' is required." >&2; exit 1; }
done

echo "==> Fetching app DB password from Secret Manager (${DB_PASSWORD_SECRET})"
DB_PASSWORD="$(gcloud secrets versions access latest \
  --secret="${DB_PASSWORD_SECRET}" --project="${GCP_PROJECT_ID}")"

echo "==> Starting Cloud SQL Auth Proxy (${PROXY_BIN}) for ${INSTANCE_CONNECTION_NAME}"
if [ "${PROXY_BIN}" = "cloud-sql-proxy" ]; then
  "${PROXY_BIN}" --address 127.0.0.1 --port "${PROXY_PORT}" "${INSTANCE_CONNECTION_NAME}" &
else
  "${PROXY_BIN}" -instances="${INSTANCE_CONNECTION_NAME}=tcp:${PROXY_PORT}" &
fi
PROXY_PID=$!
trap 'kill "${PROXY_PID}" 2>/dev/null || true' EXIT

# Wait for the proxy to accept connections.
for i in $(seq 1 30); do
  if (exec 3<>"/dev/tcp/127.0.0.1/${PROXY_PORT}") 2>/dev/null; then
    exec 3>&- 3<&-
    echo "==> Proxy is listening on 127.0.0.1:${PROXY_PORT}"
    break
  fi
  [ "${i}" -eq 30 ] && { echo "ERROR: proxy did not start in time" >&2; exit 1; }
  sleep 1
done

export DATABASE_URL="postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${PROXY_PORT}/${DB_NAME}?schema=public"

case "${ACTION}" in
  migrate)
    echo "==> Applying migrations through the proxy"
    bash "${SCRIPT_DIR}/migrate.sh"
    ;;
  seed)
    echo "==> Seeding through the proxy"
    bash "${SCRIPT_DIR}/seed.sh"
    ;;
  *)
    echo "ERROR: unknown action '${ACTION}' (expected: migrate | seed)" >&2
    exit 1
    ;;
esac

echo "==> Done (${ACTION})"
