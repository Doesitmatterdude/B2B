#!/usr/bin/env bash
# Apply Prisma migrations and the role-aware RLS SQL (enable + policies).
# Used by docker-compose, CI, and the GCP deploy workflow.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="${SCRIPT_DIR}/../../apps/api"

cd "${API_DIR}"

echo "==> Generating Prisma client"
pnpm exec prisma generate

echo "==> Applying Prisma migrations (deploy)"
pnpm exec prisma migrate deploy

# Apply RLS enable + policies after schema migrations.
# These raw SQL files live alongside the Prisma schema (created in task 2.2).
RLS_DIR="${API_DIR}/prisma/rls"
if [ -d "${RLS_DIR}" ]; then
  for sql in "${RLS_DIR}"/*.sql; do
    [ -e "${sql}" ] || continue
    echo "==> Applying RLS SQL: $(basename "${sql}")"
    pnpm exec prisma db execute --file "${sql}" --schema prisma/schema.prisma
  done
else
  echo "==> No RLS SQL directory yet (prisma/rls); skipping."
fi

echo "==> Migrations complete"
