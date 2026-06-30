#!/usr/bin/env bash
# Seed the database with baseline data (operator tenant, admin user, item catalog,
# default settings such as SHORTFALL_THRESHOLD). Delegates to the Prisma seed script.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_DIR="${SCRIPT_DIR}/../../apps/api"

cd "${API_DIR}"

echo "==> Seeding database"
pnpm exec ts-node prisma/seed.ts
echo "==> Seed complete"
