# Bucato Laundry Service Management System (BLS)

A B2B laundry operations platform for institutional clients (Hotels, Hostels, PGs,
Coaching Centers, Schools). BLS enforces a strict four-stage count workflow
(Pickup → Tagging → Packing → Delivery), drives a nine-stage lot lifecycle,
isolates data along two axes (operator tenant + per-client scope) at the database
layer with PostgreSQL Row-Level Security, and supports offline field operations
for delivery workers.

> Billing/invoicing (incl. GST) is intentionally **out of scope** for this build
> (Requirement 23). Rate-card data is persisted for future use only.

## Monorepo Layout

This is a [pnpm workspaces](https://pnpm.io/workspaces) monorepo.

```
bucato/
├── apps/
│   ├── api/        # NestJS modular monolith (REST API, RLS, BullMQ, outbox)
│   └── web/        # React 18 + Vite (Admin portal + worker PWA)
├── packages/
│   └── shared/     # @bls/shared — Zod schemas, enums, money/datetime helpers
├── infra/
│   ├── docker/     # Dockerfiles for api/web/nginx
│   ├── nginx/      # reverse proxy / TLS / SPA fallback
│   ├── gcp/        # production IaC (Cloud SQL, Memorystore, Cloud Run, GCS)
│   └── scripts/    # migrate.sh, seed.sh
├── .github/workflows/  # CI/CD (ci, e2e, build-images, deploy)
├── docker-compose.yml       # local/dev: postgres, redis, api, web, nginx
└── docker-compose.prod.yml  # reference (prod uses managed GCP services)
```

## Tech Stack

| Layer        | Technology                                                        |
| ------------ | ----------------------------------------------------------------- |
| Language     | TypeScript everywhere                                             |
| Backend      | NestJS modular monolith, Prisma, PostgreSQL 15 + RLS              |
| Frontend     | React 18 + Vite, TanStack Query, Zustand, Tailwind + shadcn/ui    |
| Async        | BullMQ on Redis 7 + transactional outbox + in-process event bus  |
| Validation   | Shared Zod schemas (`@bls/shared`) used by both frontend & backend |
| Object store | Private GCS bucket, signed-URL access only                       |
| Prod hosting | GCP: Cloud SQL (daily backups + PITR), Memorystore, Cloud Run    |

## Conventions

- **Time:** stored in UTC (`timestamptz`); displayed in **Asia/Kolkata**.
- **Money:** stored as integer **paise** (`BigInt`); displayed as **INR**.
- **IDs:** UUID v4 primary keys.
- **Soft delete:** `deletedAt` column; excluded from reads, retained in storage.
- **Isolation:** `tenantId` on every row; `clientId` on every client-owned row.

## Getting Started (local/dev)

```bash
# 1. Install dependencies for all workspaces
pnpm install

# 2. Copy env template and fill values
cp .env.example .env

# 3. Bring up the local stack (postgres, redis, api, web, nginx)
docker compose up --build

# Or run apps directly during development
pnpm --filter @bls/shared build
pnpm --filter @bls/api dev
pnpm --filter @bls/web dev
```

## Useful Scripts

| Command                   | Description                                  |
| ------------------------- | -------------------------------------------- |
| `pnpm build`              | Build all workspaces                         |
| `pnpm lint`               | Lint all workspaces                          |
| `pnpm typecheck`          | Type-check all workspaces                    |
| `pnpm test`               | Run all workspace tests                      |
| `pnpm test:integration`   | API integration tests                        |
| `pnpm test:pbt`           | Property-based tests (fast-check)            |
| `pnpm test:e2e`           | Playwright end-to-end tests                  |

## Documentation

The full requirements, design, and implementation plan live under
`.kiro/specs/bucato-laundry-service/`.
