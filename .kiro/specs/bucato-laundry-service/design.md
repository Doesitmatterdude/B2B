# Design Document

## Overview

The Bucato Laundry Service Management System (BLS) is a B2B laundry operations platform for institutional clients (Hotels, Hostels, PGs, Coaching Centers, Schools). It enforces a strict four-stage count workflow (Pickup, Tagging, Packing, Delivery), drives a nine-stage lot lifecycle, isolates data along two axes (operator tenant and per-client scope) at the database layer, and supports offline field operations for delivery workers.

This design realizes all 25 requirements with a **modular monolith** NestJS backend, a **React 18 + TypeScript** frontend split into an Admin portal and a worker PWA, **PostgreSQL 15** with Row-Level Security (RLS) for two-axis isolation, **Redis 7** for rate limiting / OTP / token revocation, **BullMQ on Redis** for durable asynchronous job processing backed by a transactional outbox, and **Google Cloud Platform** for hosting and object storage. In production the data tier runs on managed GCP services — **Cloud SQL for PostgreSQL** (automated daily backups + point-in-time recovery), **Memorystore for Redis**, a **private GCS bucket** for media, and the app tier on **Cloud Run**. Billing/invoicing is explicitly out of scope (Requirement 23); rate-card data is persisted for future use only.

### Isolation Model at a Glance

Isolation is enforced along **two independent axes**, both implemented at the database via RLS:

- **Operator Tenant axis (`tenantId`)** — every record carries a non-null `tenantId` identifying the owning **Operator Tenant** (the Bucato business). In this build there is exactly **one** operator tenant, so `tenantId` holds the same value for all current data; the column exists to enable future multi-operator SaaS scale. RLS on every table always scopes by `tenantId`.
- **Client Scope axis (`clientId`)** — every client-owned record carries a `clientId` (Client Scope). For non-Admin Worker roles, RLS additionally restricts rows to the worker's authorized client id(s). Admin policies scope by tenant only, so Admin can aggregate across all clients **within** the operator tenant while workers remain client-scoped. (Requirement 3.)

### Design Goals and Mapping

| Goal | Requirements | Approach |
| --- | --- | --- |
| Strict, auditable workflow | 8-13, 20 | State machines in service layer + append-only audit log |
| Zero cross-client and cross-tenant leakage | 3 | `tenantId` + `clientId` columns + role-aware Postgres RLS + per-request session GUCs |
| Resilient field capture | 8, 11, 16, 21 | PWA + IndexedDB queues + idempotency keys + version tokens + signed URLs |
| Reliable async processing | 12, 18, 19, 25 | Transactional outbox + BullMQ job queue + in-process domain events |
| Secure access | 1, 2, 22 | JWT(15m)/rotating refresh(7d) w/ reuse detection, httpOnly cookie + CSRF, Argon2id, phone OTP, RBAC at 3 layers, token-bucket |
| Operational insight | 4, 5, 17, 18 | Incremental daily rollups, dashboard KPIs, CSV/PDF exports |
| India-market presentation | 24 | UTC storage, Asia/Kolkata display, INR paise, dark mode |

### Key Technology Decisions

- **Modular monolith over microservices** — a single deployable NestJS app with strong module boundaries reduces operational complexity for the first build while preserving a clean path to extraction. Each domain (auth, clients, lots, etc.) is a self-contained Nest module. Asynchronous work is decoupled via an **in-process domain-event bus** and a **BullMQ job queue**, NOT a separate service tier — the system remains a modular monolith. (Supports maintainability across Req 2-25.)
- **Prisma + role-aware raw RLS** — Prisma provides typed data access and migrations; two-axis isolation is enforced by Postgres RLS driven by session variables (`app.tenant_id`, `app.role`, `app.client_scope`) set inside every Prisma interactive transaction. This guarantees isolation even if a service-layer filter is forgotten (Req 3). Session variables are set with parameterized `set_config(...)` calls, never string interpolation.
- **Transactional outbox + BullMQ** — alert/notification-producing events write an `Outbox` row in the SAME transaction as the domain change; a relay worker drains pending rows into BullMQ, which delivers durably with retries and resumes after restart (Req 25). The analytics daily rollup runs as a scheduled, incremental BullMQ job (Req 18, 25.4).
- **Money as `bigint` paise**, **time as `timestamptz` in UTC**, **PKs as UUID v4**, **soft-delete via `deletedAt`**, **`tenantId` on every table**, **`clientId` on every client-owned table**, **`version` optimistic-concurrency token on offline-syncable records** — uniform data conventions (Req 3, 16, 24).
- **Shared Zod schema package** — a single source of truth for validation, shared between the React frontend (React Hook Form resolvers) and NestJS backend (DTO validation pipe), eliminating drift.

## Architecture

### System Context

```mermaid
graph TB
  subgraph Clients["Client Devices"]
    DB_PWA["Delivery Boy PWA<br/>(offline-capable)"]
    TAG["Tagger Tablet PWA"]
    PCK["Packer Tablet PWA"]
    ADMIN["Admin Web Portal<br/>(React SPA)"]
  end

  subgraph Edge["GCP Edge"]
    NGINX["Nginx<br/>(TLS, reverse proxy,<br/>static assets)"]
  end

  subgraph App["NestJS Modular Monolith"]
    API["REST API + Guards<br/>(JWT, RBAC, RateLimit)"]
    SVC["Domain Services<br/>(state machines)"]
    EVENTS["In-process Domain<br/>Event Bus"]
    OUTBOX["Outbox Relay<br/>(drains PENDING rows)"]
    JOBS["BullMQ Workers<br/>(notifications, rollups)"]
    PRISMA["Prisma Client<br/>(RLS tx wrapper)"]
  end

  subgraph Data["Data Tier (managed in prod)"]
    PG[("Cloud SQL: PostgreSQL 15<br/>+ RLS, daily backups, PITR")]
    REDIS[("Memorystore: Redis 7<br/>OTP / tokens / buckets / BullMQ")]
    GCS[("Private GCS Bucket<br/>photos / signatures")]
  end

  subgraph Ext["External Providers"]
    WA["WhatsApp Business API"]
    SMS["SMS Gateway"]
    PUSH["Web Push (VAPID)"]
  end

  DB_PWA & TAG & PCK & ADMIN --> NGINX --> API
  API --> SVC --> PRISMA --> PG
  SVC --> EVENTS
  EVENTS --> OUTBOX
  OUTBOX --> PG
  OUTBOX --> REDIS
  REDIS --> JOBS
  JOBS --> WA --> SMS
  JOBS --> PUSH
  SVC --> REDIS
  SVC --> GCS
```

### Data Path: Field Capture to Admin Visibility

This shows how a count entered by a worker flows through the API into the database and becomes visible to Admin, with tenant isolation enforced at the database boundary.

```mermaid
sequenceDiagram
  participant W as Delivery Boy / Tagger / Packer
  participant PWA as PWA + IndexedDB
  participant API as NestJS API (Guards)
  participant SVC as Count Service (State Machine)
  participant TX as Prisma RLS Transaction
  participant PG as PostgreSQL (RLS)
  participant ADM as Admin Portal

  W->>PWA: Enter count (offline-safe), attach idempotencyKey + base version
  PWA->>API: POST /lots/.../counts (JWT, Idempotency-Key)
  API->>API: Verify JWT, RBAC route guard, rate limit
  API->>SVC: dispatch(count, ctx{userId, tenantId, role, clientScope})
  SVC->>SVC: Validate stage order + discrepancy/block rules
  SVC->>TX: runInContext({tenantId, role, clientScope}, fn)
  TX->>PG: select set_config('app.tenant_id', :tenantId, true)
  TX->>PG: select set_config('app.role', :role, true)
  TX->>PG: select set_config('app.client_scope', :clientScopeCsv, true)
  TX->>PG: INSERT/UPDATE count, lot, history, outbox (RLS filters by tenant + client)
  PG-->>TX: rows (tenant + client-scoped only)
  TX-->>SVC: result
  SVC-->>API: 201 (or 409 idempotent replay / 409 version conflict / 422 validation)
  ADM->>API: GET /lots?status=... (JWT, Admin tenant ctx)
  API->>TX: runInContext({tenantId, role: ADMIN})
  TX->>PG: SELECT ... (RLS auto-filters by tenant only for Admin)
  PG-->>ADM: only this operator tenant's lots, across all clients
```

### Two-Axis Data Isolation (Operator Tenant + Client Scope)

Every record carries a `tenantId` (the **Operator Tenant** — one shared value in this build) and, for client-owned records, a `clientId` (**Client Scope**). RLS always denies rows whose `tenantId` does not match the request context. For **Worker** roles, RLS additionally denies rows whose `clientId` is not in the worker's authorized client scope. **Admin** policies scope by tenant only, so Admin reads span all clients within the operator tenant. Hostel/PG sub-grouping by Bag is a third, intra-client axis.

```mermaid
graph LR
  subgraph WReq["Worker Request Context"]
    WCTX["app.tenant_id = OperatorT<br/>app.role = TAGGER<br/>app.client_scope = {Client_42}"]
  end

  subgraph AReq["Admin Request Context"]
    ACTX["app.tenant_id = OperatorT<br/>app.role = ADMIN"]
  end

  subgraph PGRLS["PostgreSQL RLS (tenant always; client for workers)"]
    T1["lots tenant=OperatorT / client=Client_42 ✔"]
    T2["lots tenant=OperatorT / client=Client_99 ✖ (worker: out of client scope)"]
    T3["lots tenant=OtherOperator ✖ (any role: cross-tenant)"]
  end

  WCTX --> T1
  WCTX -. blocked .-> T2
  WCTX -. blocked .-> T3
  ACTX --> T1
  ACTX --> T2
  ACTX -. blocked .-> T3
```

**Admin cross-client dashboards & analytics.** Because Admin policies require only `tenantId = current_setting('app.tenant_id')` (no `clientId` predicate), Admin queries, dashboard KPIs (Req 17), and analytics rollups (Req 18) aggregate freely across every client within the operator tenant, while never crossing into another operator tenant. Worker queries, by contrast, can never see another client's rows because their policy carries the additional `clientId = ANY(current_setting('app.client_scope'))` predicate. This realizes the cross-client + cross-tenant non-leakage property (Req 3.9).

### Request Lifecycle and Layering

```mermaid
graph TD
  REQ["HTTP Request"] --> RL["RateLimitGuard<br/>(Redis token bucket)"]
  RL --> AUTH["JwtAuthGuard<br/>(verify access token)"]
  AUTH --> RBAC["RolesGuard<br/>(route-level RBAC)"]
  RBAC --> PIPE["ZodValidationPipe<br/>(shared schemas)"]
  PIPE --> CTRL["Controller"]
  CTRL --> SVCL["Service Layer<br/>(RBAC + business rules + state machines)"]
  SVCL --> TENANT["ContextTransaction<br/>(set_config app.tenant_id,<br/>app.role, app.client_scope)"]
  TENANT --> RLSL["PostgreSQL RLS<br/>(tenant + client-scope enforcement)"]
  SVCL --> AUDIT["AuditInterceptor<br/>(append-only log)"]
```

Three independent RBAC enforcement points satisfy Requirement 2.1: the **route guard** (coarse role gate), the **service layer** (action + ownership checks), and **Postgres RLS** (final tenant + client-scope guarantee).

## Project Structure

The complete repository layout. This is a monorepo with three workspaces (backend, frontend, shared) plus infra and CI/CD.

```text
bucato/
├── README.md
├── package.json                         # workspace root (pnpm workspaces)
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── .env.example
├── docker-compose.yml                   # LOCAL/DEV: postgres, redis, api, web, nginx
├── docker-compose.prod.yml              # (reference) prod uses Cloud SQL + Memorystore + Cloud Run
├── .github/
│   └── workflows/
│       ├── ci.yml                       # lint, typecheck, unit, integration, PBT
│       ├── e2e.yml                       # Playwright e2e on PR
│       ├── build-images.yml             # build & push Docker images to GCP Artifact Registry
│       └── deploy.yml                    # deploy to GCP (Cloud Run / GCE), run migrations
│
├── infra/
│   ├── docker/
│   │   ├── api.Dockerfile               # multi-stage NestJS build
│   │   ├── web.Dockerfile               # multi-stage Vite build -> static
│   │   └── nginx.Dockerfile
│   ├── nginx/
│   │   ├── nginx.conf                   # TLS, gzip, SPA fallback, /api proxy, security headers
│   │   └── conf.d/bls.conf
│   ├── gcp/
│   │   ├── cloud-run.api.yaml           # Cloud Run service (zero-downtime, autohealing)
│   │   ├── cloud-sql.tf                 # Cloud SQL Postgres 15: daily backups + PITR (Req 22.2,22.3)
│   │   ├── memorystore.tf               # Memorystore Redis (BullMQ + OTP/tokens/buckets)
│   │   ├── cloudsql-connector.md        # Cloud SQL connector / pooler compatible w/ per-request RLS tx
│   │   ├── backup-policy.md             # Cloud SQL managed backups + PITR config (Req 22)
│   │   └── gcs-bucket.tf                # private bucket, signed-URL only (Req 21)
│   └── scripts/
│       ├── migrate.sh
│       └── seed.sh
│
├── packages/
│   └── shared/                          # @bls/shared — Zod schemas + types + enums
│       ├── package.json
│       ├── src/
│       │   ├── index.ts
│       │   ├── enums.ts                 # ClientType, Role, LotStatus, CountStage, etc.
│       │   ├── money.ts                 # paise helpers (Req 24)
│       │   ├── datetime.ts              # UTC <-> Asia/Kolkata helpers (Req 24)
│       │   └── schemas/
│       │       ├── auth.schema.ts
│       │       ├── client.schema.ts
│       │       ├── bag.schema.ts
│       │       ├── count.schema.ts      # stage 1-4 count payloads + idempotencyKey
│       │       ├── lot.schema.ts
│       │       ├── discrepancy.schema.ts
│       │       ├── investigation.schema.ts
│       │       ├── complaint.schema.ts
│       │       └── packing-slip.schema.ts   # round-trip parse/serialize (Req 10A)
│       └── tsconfig.json
│
├── apps/
│   ├── api/                             # NestJS backend (modular monolith)
│   │   ├── package.json
│   │   ├── nest-cli.json
│   │   ├── tsconfig.json
│   │   ├── prisma/
│   │   │   ├── schema.prisma            # all tables (see Data Model)
│   │   │   ├── migrations/
│   │   │   ├── rls/
│   │   │   │   ├── 001_enable_rls.sql   # ALTER TABLE ... ENABLE ROW LEVEL SECURITY
│   │   │   │   └── 002_policies.sql     # role-aware USING/WITH CHECK policies (tenant + client)
│   │   │   └── seed.ts
│   │   ├── test/
│   │   │   ├── integration/             # supertest + ephemeral Postgres
│   │   │   │   ├── tenant-isolation.int-spec.ts
│   │   │   │   ├── workflow.int-spec.ts
│   │   │   │   └── offline-sync.int-spec.ts
│   │   │   ├── pbt/                      # property-based tests (fast-check)
│   │   │   │   ├── cross-tenant.pbt-spec.ts        # cross-client + cross-tenant non-leakage
│   │   │   │   ├── sync-idempotence.pbt-spec.ts
│   │   │   │   ├── sync-version-conflict.pbt-spec.ts   # optimistic concurrency (Req 16.7,16.8)
│   │   │   │   ├── refresh-reuse.pbt-spec.ts           # refresh rotation & reuse detection (Req 1.11,1.12)
│   │   │   │   ├── outbox-at-least-once.pbt-spec.ts    # transactional outbox (Req 25.1-25.3)
│   │   │   │   ├── packing-slip-roundtrip.pbt-spec.ts
│   │   │   │   ├── stage-attribution.pbt-spec.ts
│   │   │   │   └── generators.ts        # arbitraries for clients/lots/counts
│   │   │   └── jest-e2e.json
│   │   └── src/
│   │       ├── main.ts                  # bootstrap, helmet, global pipes/filters
│   │       ├── app.module.ts
│   │       ├── config/
│   │       │   ├── config.module.ts
│   │       │   ├── env.validation.ts    # Zod-validated env
│   │       │   └── configuration.ts
│   │       ├── common/
│   │       │   ├── decorators/          # @Roles, @CurrentUser, @TenantId, @ClientScope, @Idempotent
│   │       │   ├── dto/                 # pagination, base response
│   │       │   ├── errors/              # AppException hierarchy, error codes
│   │       │   ├── events/              # in-process domain events (Stage3Recorded, ShortfallDetected, DiscrepancyRecorded)
│   │       │   ├── filters/             # AllExceptionsFilter -> RFC7807
│   │       │   ├── pipes/               # ZodValidationPipe
│   │       │   └── utils/               # money, datetime, gps
│   │       ├── guards/
│   │       │   ├── jwt-auth.guard.ts
│   │       │   ├── roles.guard.ts
│   │       │   └── rate-limit.guard.ts  # Redis token bucket (Req 22)
│   │       ├── interceptors/
│   │       │   ├── audit.interceptor.ts # append-only audit (Req 20)
│   │       │   └── transform.interceptor.ts
│   │       ├── prisma/
│   │       │   ├── prisma.module.ts
│   │       │   ├── prisma.service.ts
│   │       │   └── context.service.ts   # runInContext({tenantId,role,clientScope}, fn): parameterized set_config
│   │       └── modules/
│   │           ├── auth/                # JWT, refresh, OTP, lockout, logout (Req 1)
│   │           │   ├── auth.module.ts
│   │           │   ├── auth.controller.ts
│   │           │   ├── auth.service.ts
│   │           │   ├── otp.service.ts   # 6-digit, 5-min TTL, Redis-backed
│   │           │   ├── token.service.ts # access/refresh, revocation list
│   │           │   └── strategies/jwt.strategy.ts
│   │           ├── rbac/                # roles, permission matrix (Req 2)
│   │           │   ├── rbac.module.ts
│   │           │   ├── permissions.ts
│   │           │   └── rbac.service.ts
│   │           ├── tenancy/             # tenant + client-scope context resolution (Req 3)
│   │           │   ├── tenancy.module.ts
│   │           │   ├── request-context.ts   # {tenantId, role, clientScope[]}
│   │           │   └── tenancy.service.ts
│   │           ├── clients/             # CRUD, wizard, item columns, 360 (Req 4,6)
│   │           │   ├── clients.module.ts
│   │           │   ├── clients.controller.ts
│   │           │   ├── clients.service.ts
│   │           │   └── client-360.service.ts
│   │           ├── schedules/           # weekly calendar, holidays, routes (Req 5)
│   │           │   ├── schedules.module.ts
│   │           │   ├── schedules.controller.ts
│   │           │   └── schedules.service.ts
│   │           ├── item-catalog/        # Item_Type_Catalog (Req 6)
│   │           │   ├── item-catalog.module.ts
│   │           │   ├── item-catalog.controller.ts
│   │           │   └── item-catalog.service.ts
│   │           ├── bags/                # bag assign/validate/totals (Req 7)
│   │           │   ├── bags.module.ts
│   │           │   ├── bags.controller.ts
│   │           │   └── bags.service.ts
│   │           ├── lots/                # lifecycle state machine (Req 12,13)
│   │           │   ├── lots.module.ts
│   │           │   ├── lots.controller.ts
│   │           │   ├── lots.service.ts
│   │           │   └── lot-lifecycle.machine.ts
│   │           ├── counts/              # stage 1-4 counts, workflow enforce (Req 8-12)
│   │           │   ├── counts.module.ts
│   │           │   ├── counts.controller.ts
│   │           │   ├── counts.service.ts
│   │           │   ├── count-stage.machine.ts
│   │           │   ├── count-entries.service.ts  # normalized CountEntry write + stageN rollup (Req 12.6)
│   │           │   ├── stage1-pickup.service.ts
│   │           │   ├── stage2-tagging.service.ts
│   │           │   ├── stage3-packing.service.ts
│   │           │   ├── stage4-delivery.service.ts
│   │           │   └── packing-slip.service.ts   # generate + parse (Req 10A)
│   │           ├── reconciliation/      # 3-way recon, shortfall attribution (Req 10)
│   │           │   ├── reconciliation.module.ts
│   │           │   └── reconciliation.service.ts
│   │           ├── investigations/      # case lifecycle (Req 14)
│   │           │   ├── investigations.module.ts
│   │           │   ├── investigations.controller.ts
│   │           │   ├── investigations.service.ts
│   │           │   └── investigation.machine.ts
│   │           ├── complaints/          # complaint lifecycle (Req 15)
│   │           │   ├── complaints.module.ts
│   │           │   ├── complaints.controller.ts
│   │           │   └── complaints.service.ts
│   │           ├── notifications/       # WhatsApp->SMS->push, internal-only (Req 19)
│   │           │   ├── notifications.module.ts
│   │           │   ├── notifications.service.ts
│   │           │   ├── channels/whatsapp.channel.ts
│   │           │   ├── channels/sms.channel.ts
│   │           │   └── channels/webpush.channel.ts
│   │           ├── analytics/           # rollups + reports + CSV/PDF (Req 18)
│   │           │   ├── analytics.module.ts
│   │           │   ├── analytics.controller.ts
│   │           │   ├── analytics.service.ts
│   │           │   ├── rollup.processor.ts  # incremental daily rollup as repeatable BullMQ job (raw SQL $queryRaw)
│   │           │   └── export.service.ts
│   │           ├── jobs/                # BullMQ queue setup + processors (Req 25.2,25.3)
│   │           │   ├── jobs.module.ts
│   │           │   ├── queue.config.ts  # BullMQ connection to Redis/Memorystore
│   │           │   ├── notification.processor.ts  # WhatsApp->SMS->web push w/ retries
│   │           │   └── scheduler.ts     # repeatable jobs (daily rollup)
│   │           ├── outbox/              # transactional outbox (Req 25.1-25.3)
│   │           │   ├── outbox.module.ts
│   │           │   ├── outbox.service.ts    # writes Outbox row in domain transaction
│   │           │   └── outbox-relay.worker.ts  # drains PENDING rows -> enqueues BullMQ jobs
│   │           ├── audit/               # append-only audit log (Req 20)
│   │           │   ├── audit.module.ts
│   │           │   ├── audit.controller.ts
│   │           │   └── audit.service.ts
│   │           ├── media/               # GCS upload + signed URLs (Req 21)
│   │           │   ├── media.module.ts
│   │           │   ├── media.controller.ts
│   │           │   └── media.service.ts  # content-type allowlist + size limit + bounded TTL signed URLs
│   │           ├── dashboard/           # KPIs, today schedule, alert strip (Req 17)
│   │           │   ├── dashboard.module.ts
│   │           │   ├── dashboard.controller.ts
│   │           │   └── dashboard.service.ts
│   │           └── sync/                # offline batch sync endpoint (Req 16)
│   │               ├── sync.module.ts
│   │               ├── sync.controller.ts
│   │               └── sync.service.ts  # idempotency dedupe, version-conflict (409), retry
│   │
│   └── web/                             # React 18 + TS + Vite (admin + worker PWA)
│       ├── package.json
│       ├── vite.config.ts               # Workbox PWA plugin
│       ├── index.html
│       ├── tailwind.config.ts
│       ├── postcss.config.js
│       ├── tsconfig.json
│       ├── public/
│       │   ├── manifest.webmanifest
│       │   └── icons/
│       └── src/
│           ├── main.tsx
│           ├── App.tsx
│           ├── routes.tsx               # role-aware routing (admin vs worker)
│           ├── theme/
│           │   ├── theme-provider.tsx   # dark mode (Req 24.4)
│           │   └── tokens.css
│           ├── components/
│           │   ├── ui/                  # shadcn/ui primitives (button, dialog, table...)
│           │   ├── charts/              # Recharts wrappers
│           │   ├── count-grid/          # per-item count input grid (live total)
│           │   ├── signature-pad/       # digital signature capture
│           │   ├── photo-capture/       # camera + compress
│           │   └── sync-indicator/      # offline / pending / failed badge
│           ├── hooks/
│           │   ├── use-auth.ts
│           │   ├── use-online-status.ts
│           │   ├── use-geolocation.ts
│           │   └── use-idempotency-key.ts
│           ├── lib/
│           │   ├── api-client.ts        # fetch wrapper, auth refresh (cookie), CSRF header, Idempotency-Key
│           │   ├── query-client.ts      # TanStack Query config
│           │   ├── money.ts             # paise -> INR (re-export @bls/shared)
│           │   └── datetime.ts          # UTC -> Asia/Kolkata (re-export @bls/shared)
│           ├── stores/                  # Zustand
│           │   ├── auth.store.ts        # access token in memory only (Req 1.13)
│           │   ├── theme.store.ts
│           │   └── sync.store.ts
│           ├── pwa/
│           │   ├── service-worker.ts    # Workbox: precache, background sync
│           │   ├── sync-queue.ts        # drain count-data IndexedDB queue on reconnect (Req 16)
│           │   └── register-sw.ts
│           ├── offline/
│           │   ├── db.ts                # IndexedDB (idb) schema: countQueue, mediaQueue, drafts, cache
│           │   ├── queue-repo.ts        # enqueue/dequeue, retry counter (max 5), base version capture
│           │   ├── media-queue.ts       # independent resumable media upload queue via GCS signed URLs (Req 16.9)
│           │   └── conflict.ts          # surface server conflict + version-conflict responses
│           ├── features/
│           │   ├── admin/               # Admin portal pages
│           │   │   ├── dashboard/DashboardPage.tsx
│           │   │   ├── clients/ClientsListPage.tsx
│           │   │   ├── clients/ClientWizard.tsx
│           │   │   ├── clients/Client360Page.tsx
│           │   │   ├── schedules/CalendarPage.tsx
│           │   │   ├── schedules/DailyRoutePage.tsx
│           │   │   ├── catalog/ItemCatalogPage.tsx
│           │   │   ├── bags/BagsPage.tsx
│           │   │   ├── lots/LotsListPage.tsx
│           │   │   ├── lots/LotDetailPage.tsx
│           │   │   ├── investigations/InvestigationsPage.tsx
│           │   │   ├── complaints/ComplaintsPage.tsx
│           │   │   ├── analytics/ReportsPage.tsx
│           │   │   ├── audit/AuditLogPage.tsx
│           │   │   └── settings/SettingsPage.tsx
│           │   └── worker/              # Worker PWA flows
│           │       ├── delivery-boy/PickupCountFlow.tsx   # Stage 1
│           │       ├── delivery-boy/DeliveryCountFlow.tsx # Stage 4
│           │       ├── tagger/TaggingQueue.tsx
│           │       ├── tagger/TaggingCountFlow.tsx        # Stage 2 + defects
│           │       ├── packer/PackerQueue.tsx
│           │       └── packer/PackingCountFlow.tsx        # Stage 3 + reconciliation
│           └── test/
│               ├── unit/
│               └── e2e/                 # Playwright specs
```

## Data Model

All tables share these conventions (Req 3, 24):
- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` (UUID v4)
- `tenantId UUID NOT NULL` identifying the owning **Operator Tenant** (the tenant axis; one shared value in this build, reserved for future multi-operator scale)
- `clientId UUID` (Client Scope) on every **client-owned** record, so worker client-scoping RLS can apply (Req 3.1, 3.3)
- `createdAt timestamptz NOT NULL DEFAULT now()`, `updatedAt timestamptz`
- `deletedAt timestamptz NULL` (soft delete; excluded from reads, retained in storage — Req 3.6)
- `version Int DEFAULT 0` optimistic-concurrency **Version Token** on records mutable by offline sync (Lot, LotItem), incremented on each modification (Req 16.7, 16.8)
- Money stored as `BigInt` paise; timestamps stored UTC.
- RLS enabled on every table, scoped by tenant always and by client for Worker roles (see Tenant Isolation section).

### Entity Relationship Overview

```mermaid
erDiagram
  CLIENT ||--o{ CLIENTSCHEDULE : has
  CLIENT ||--o{ CLIENTITEMCOLUMN : configures
  CLIENT ||--o{ CLIENTBAG : owns
  CLIENT ||--o{ LOT : generates
  CLIENT ||--o{ COMPLAINT : subject_of
  CLIENT ||--o{ RATECARD : priced_by
  ITEMTYPECATALOG ||--o{ CLIENTITEMCOLUMN : drawn_from
  LOT ||--o{ LOTITEM : contains
  LOT ||--o{ LOTSTATUSHISTORY : tracks
  LOT ||--o{ SIGNATURE : signed_by
  LOT ||--o{ DISCREPANCY : raises
  LOT ||--o{ DEFECT : flags
  LOT ||--o{ PENDINGITEM : defers
  LOT ||--o{ INVESTIGATION : triggers
  LOTITEM ||--o{ COUNTENTRY : recorded_by
  CLIENTBAG ||--o{ LOTITEM : groups
  INVESTIGATION ||--o{ INVESTIGATIONEVENT : logs
  USER ||--o{ LOTSTATUSHISTORY : acts
  USER }o--|| ROLE : assigned
  USER ||--o{ COUNTENTRY : records
  MEDIAFILE ||--o{ DEFECT : attached_to
  MEDIAFILE ||--o{ SIGNATURE : stored_as
  ITEMTYPECATALOG ||--o{ COUNTENTRY : typed_by
  SETTING ||--o{ CLIENT : configures_thresholds
  OUTBOX ||--o{ NOTIFICATION : eventually_produces
```

### Prisma Schema

```prisma
// apps/api/prisma/schema.prisma
generator client {
  provider = "prisma-client-js"
}
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum Role          { ADMIN DELIVERY_BOY TAGGER PACKER }
enum ClientType    { HOTEL HOSTEL PG COACHING_CENTER SCHOOL }
enum LotStatus     { COLLECTED TAGGED WASHED DRYING IRONED PACKED READY DELIVERED COMPLETED }
enum CountStage    { STAGE_1 STAGE_2 STAGE_3 STAGE_4 }
enum DiscrepancyKind { MISSING EXTRA UNKNOWN FOUND }
enum DefectKind    { STAINED TORN BURN BUTTON_MISSING }
enum PendingKind   { MISSING DEFERRED }
enum InvestigationStatus { OPEN INVESTIGATING RECOVERED COMPENSATION CLOSED }
enum ComplaintType  { MISSING_ITEM DAMAGE DELAY WRONG_COUNT QUALITY OTHER }
enum ComplaintStatus { OPEN IN_PROGRESS RESOLVED }
enum BagStatus      { ACTIVE INACTIVE }
enum MediaKind      { PHOTO SIGNATURE }
enum SyncState      { PENDING APPLIED CONFLICT FAILED }
enum OutboxStatus   { PENDING PROCESSING DONE FAILED }
enum SettingKey     { SHORTFALL_THRESHOLD OTP_IP_RATE_LIMIT MEDIA_MAX_BYTES SIGNED_URL_TTL_SECONDS }

model User {
  id           String   @id @default(uuid())
  tenantId     String                       // owning tenant scope
  role         Role
  name         String
  email        String?  @unique             // Admin only
  passwordHash String?                       // Argon2id, Admin only (Req 1.7)
  phone        String?  @unique             // Worker only (Req 1.2)
  isActive     Boolean  @default(true)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  deletedAt    DateTime?
  statusHistory LotStatusHistory[]
  countEntries  CountEntry[]
  @@index([tenantId])
}

model Client {
  id           String     @id @default(uuid())
  tenantId     String                       // operator tenant (one value this build)
  clientId     String     @unique           // Client Scope == own id; worker scoping references this
  name         String
  clientType   ClientType
  address      String?
  contactPhone String?
  isActive     Boolean    @default(true)
  fastTat      Boolean    @default(false)   // Hotel same/next-day (Req 4.5)
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt
  deletedAt    DateTime?
  schedules    ClientSchedule[]
  itemColumns  ClientItemColumn[]
  bags         ClientBag[]
  lots         Lot[]
  complaints   Complaint[]
  rateCards    RateCard[]
  @@index([tenantId])
  @@index([clientType, isActive])
}

model ClientSchedule {
  id        String   @id @default(uuid())
  tenantId  String
  clientId  String
  weekday   Int                              // 0-6; exactly two rows per client (Req 4.4)
  kind      String                           // PICKUP | DELIVERY
  client    Client   @relation(fields: [clientId], references: [id])
  createdAt DateTime @default(now())
  deletedAt DateTime?
  @@index([tenantId])
}

model ClientItemColumn {
  id           String  @id @default(uuid())
  tenantId     String
  clientId     String
  itemTypeId   String                        // FK to catalog (Req 6.2)
  position     Int
  client       Client  @relation(fields: [clientId], references: [id])
  itemType     ItemTypeCatalog @relation(fields: [itemTypeId], references: [id])
  createdAt    DateTime @default(now())
  deletedAt    DateTime?
  @@unique([clientId, itemTypeId])
  @@index([tenantId])
}

model ItemTypeCatalog {
  id        String  @id @default(uuid())
  tenantId  String
  name      String                           // bedsheet, towel, uniform...
  isActive  Boolean @default(true)
  columns   ClientItemColumn[]
  lotItems       LotItem[]
  countEntries   CountEntry[]
  discrepancies  Discrepancy[]
  defects        Defect[]
  pendingItems   PendingItem[]
  investigations Investigation[]
  createdAt DateTime @default(now())
  deletedAt DateTime?
  @@index([tenantId])
}

model ClientBag {
  id          String    @id @default(uuid())
  tenantId    String
  clientId    String                          // Hostel/PG only (Req 7.1, 7.2)
  label       String                          // 1-100 chars (Req 7.3)
  description String?                         // 0-500 chars
  tagNumber   String                          // 1-50 chars, globally unique (Req 7.4)
  status      BagStatus @default(ACTIVE)
  client      Client    @relation(fields: [clientId], references: [id])
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt
  deletedAt   DateTime?
  @@unique([tagNumber])
  @@index([tenantId])
}

model Lot {
  id              String    @id @default(uuid())
  tenantId        String
  clientId        String
  status          LotStatus @default(COLLECTED)
  blocked         Boolean   @default(false)    // discrepancy block (Req 12.3)
  deliveredPending Boolean  @default(false)    // DELIVERED-with-pending (Req 11.6)
  idempotencyKey  String                       // Stage 1 create dedupe (Req 8.9,16.3)
  version         Int       @default(0)        // optimistic-concurrency Version Token (Req 16.7,16.8)
  stage1At        DateTime?                     // for TAT + packer ordering (Req 10.1,18)
  completedAt     DateTime?
  client          Client    @relation(fields: [clientId], references: [id])
  items           LotItem[]
  history         LotStatusHistory[]
  signatures      Signature[]
  discrepancies   Discrepancy[]
  defects         Defect[]
  pendingItems    PendingItem[]
  investigations  Investigation[]
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  deletedAt       DateTime?
  @@unique([tenantId, idempotencyKey])
  @@index([tenantId, status])
}

model LotItem {
  id          String  @id @default(uuid())
  tenantId    String
  clientId    String                           // Client Scope for worker RLS (Req 3.1)
  lotId       String
  bagId       String?                          // nullable: standard batch (Req 7.6, 8.x)
  itemTypeId  String
  // stageNCount columns are a read-optimized ROLL-UP derived from CountEntry rows
  // (the normalized source of truth); they are recomputed whenever CountEntry rows change.
  stage1Count Int     @default(0)
  stage2Count Int?
  stage3Count Int?
  stage4Count Int?
  version     Int     @default(0)              // optimistic-concurrency Version Token (Req 16.7,16.8)
  lot         Lot     @relation(fields: [lotId], references: [id])
  itemType    ItemTypeCatalog @relation(fields: [itemTypeId], references: [id])
  countEntries CountEntry[]
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  deletedAt   DateTime?
  @@index([tenantId, lotId])
  @@index([clientId])
  @@index([bagId])
}

model CountEntry {
  id              String     @id @default(uuid())
  tenantId        String
  clientId        String                        // Client Scope for worker RLS (Req 3.1)
  lotItemId       String
  stage           CountStage                    // which of the four count stages
  quantity        Int                           // 0 to 999,999 (Req 7.5, 8.8)
  recordedByUserId String
  recordedAt      DateTime
  idempotencyKey  String                        // offline dedupe (Req 16.3)
  supersededById  String?                       // re-submission chain (Req 12.6)
  recordedBy      User       @relation(fields: [recordedByUserId], references: [id])
  lotItem         LotItem    @relation(fields: [lotItemId], references: [id])
  superseder      CountEntry? @relation("CountSupersession", fields: [supersededById], references: [id])
  supersedes      CountEntry[] @relation("CountSupersession")
  createdAt       DateTime   @default(now())
  deletedAt       DateTime?
  @@unique([tenantId, idempotencyKey])
  @@index([tenantId, lotItemId, stage])
}

model LotStatusHistory {
  id           String    @id @default(uuid())
  tenantId     String
  clientId     String                          // Client Scope for worker RLS (Req 3.1)
  lotId        String
  fromStatus   LotStatus?
  toStatus     LotStatus
  actingUserId String
  overrideReason String?                        // 10-500 chars on backward (Req 13.3)
  lot          Lot       @relation(fields: [lotId], references: [id])
  actingUser   User      @relation(fields: [actingUserId], references: [id])
  createdAt    DateTime  @default(now())        // UTC (Req 13.6)
  @@index([tenantId, lotId])
}

model Signature {
  id         String    @id @default(uuid())
  tenantId   String
  clientId   String                              // Client Scope for worker RLS (Req 3.1)
  lotId      String
  stage      CountStage                          // Stage 1 and Stage 4 (Req 8.4,11.2)
  mediaFileId String
  gpsLat     Float?
  gpsLng     Float?
  lot        Lot       @relation(fields: [lotId], references: [id])
  mediaFile  MediaFile @relation(fields: [mediaFileId], references: [id])
  createdAt  DateTime  @default(now())
  @@index([tenantId, lotId])
}

model MediaFile {
  id         String   @id @default(uuid())
  tenantId   String
  clientId   String                              // Client Scope for worker RLS (Req 3.1)
  kind       MediaKind
  gcsObject  String                              // private object path (Req 21)
  contentType String                             // validated against allowlist (Req 21.3)
  sizeBytes  Int                                 // validated against MEDIA_MAX_BYTES (Req 21.3)
  signatures Signature[]
  defects    Defect[]
  createdAt  DateTime @default(now())
  deletedAt  DateTime?
  @@index([tenantId])
  @@index([clientId])
}

model Discrepancy {
  id          String          @id @default(uuid())
  tenantId    String
  clientId    String                             // Client Scope for worker RLS (Req 3.1)
  lotId       String
  bagId       String?                            // nullable (Req spec)
  itemTypeId  String
  stage       CountStage
  kind        DiscrepancyKind
  quantity    Int
  note        String?                            // <=500 chars
  lot         Lot             @relation(fields: [lotId], references: [id])
  itemType    ItemTypeCatalog @relation(fields: [itemTypeId], references: [id])
  createdAt   DateTime        @default(now())
  deletedAt   DateTime?
  @@index([tenantId, lotId])
  @@index([clientId])
}

model Defect {
  id          String     @id @default(uuid())
  tenantId    String
  clientId    String                             // Client Scope for worker RLS (Req 3.1)
  lotId       String
  bagId       String?                            // nullable
  itemTypeId  String
  kind        DefectKind
  note        String?                            // <=500 chars
  mediaFileId String                             // photo required (Req 9.4,10.7)
  lot         Lot        @relation(fields: [lotId], references: [id])
  itemType    ItemTypeCatalog @relation(fields: [itemTypeId], references: [id])
  mediaFile   MediaFile  @relation(fields: [mediaFileId], references: [id])
  createdAt   DateTime   @default(now())
  deletedAt   DateTime?
  @@index([tenantId, lotId])
  @@index([clientId])
}

model PendingItem {
  id         String      @id @default(uuid())
  tenantId   String
  clientId   String                              // Client Scope for worker RLS (Req 3.1)
  lotId      String
  bagId      String?                             // nullable
  itemTypeId String
  kind       PendingKind                         // MISSING | DEFERRED (Req 11.4)
  quantity   Int
  resolved   Boolean     @default(false)
  resolvedAt DateTime?
  lot        Lot         @relation(fields: [lotId], references: [id])
  itemType   ItemTypeCatalog @relation(fields: [itemTypeId], references: [id])
  createdAt  DateTime    @default(now())
  deletedAt  DateTime?
  @@index([tenantId, lotId])
  @@index([clientId])
}

model Investigation {
  id            String              @id @default(uuid())
  tenantId      String
  lotId         String
  clientId      String
  itemTypeId    String
  shortfallQty  Int                                // >= 1 (Req 14.1)
  originStage   CountStage
  responsibleUserId String?
  status        InvestigationStatus @default(OPEN)
  lot           Lot                 @relation(fields: [lotId], references: [id])
  itemType      ItemTypeCatalog     @relation(fields: [itemTypeId], references: [id])
  events        InvestigationEvent[]
  createdAt     DateTime            @default(now())
  updatedAt     DateTime            @updatedAt
  deletedAt     DateTime?
  @@index([tenantId, lotId])
}

model InvestigationEvent {
  id              String              @id @default(uuid())
  tenantId        String
  clientId        String                           // Client Scope for worker RLS (Req 3.1)
  investigationId String
  fromStatus      InvestigationStatus?
  toStatus        InvestigationStatus
  actingAdminId   String
  note            String?                          // <=1000 chars (Req 14.3)
  investigation   Investigation       @relation(fields: [investigationId], references: [id])
  createdAt       DateTime            @default(now())
  @@index([tenantId, investigationId])
}

model RateCard {
  id         String   @id @default(uuid())
  tenantId   String
  clientId   String
  itemTypeId String
  pricePaise BigInt                               // stored only, no invoicing (Req 23.2)
  client     Client   @relation(fields: [clientId], references: [id])
  createdAt  DateTime @default(now())
  deletedAt  DateTime?
  @@index([tenantId])
}

model Complaint {
  id        String          @id @default(uuid())
  tenantId  String
  clientId  String
  type      ComplaintType
  status    ComplaintStatus @default(OPEN)
  detail    String?
  actingAdminId String?
  client    Client          @relation(fields: [clientId], references: [id])
  createdAt DateTime        @default(now())
  updatedAt DateTime        @updatedAt
  deletedAt DateTime?
  @@index([tenantId, status])
}

model Notification {
  id          String   @id @default(uuid())
  tenantId    String
  recipientUserId String                          // Admin/Worker only, never client (Req 19)
  channel     String                              // WHATSAPP | SMS | WEBPUSH
  payload     Json
  deliveredVia String?
  status      String                              // QUEUED | SENT | FAILED
  createdAt   DateTime @default(now())
  @@index([tenantId, recipientUserId])
}

model AuditLog {
  id           String   @id @default(uuid())
  tenantId     String
  actingUserId String?
  action       String                              // AUTH | PERMISSION_DENIED | OVERRIDE | DATA_CHANGE
  entity       String
  entityId     String?
  metadata     Json?
  createdAt    DateTime @default(now())             // append-only (Req 20)
  @@index([tenantId, createdAt])
}

model AnalyticsDailyRollup {
  id            String   @id @default(uuid())
  tenantId      String
  day           DateTime                            // UTC date bucket
  bagId         String?                             // nullable
  clientId      String?
  clothesWashed Int      @default(0)
  missingItems  Int      @default(0)
  discrepancies Int      @default(0)
  avgTatSeconds Int?
  metrics       Json?
  createdAt     DateTime @default(now())
  @@unique([tenantId, day, clientId, bagId])
  @@index([tenantId, day])
}

model Machine {
  id        String   @id @default(uuid())
  tenantId  String
  name      String
  kind      String                                  // washer | dryer | iron
  isActive  Boolean  @default(true)
  createdAt DateTime @default(now())
  deletedAt DateTime?
  @@index([tenantId])
}

model Outbox {
  id          String       @id @default(uuid())
  tenantId    String
  type        String                                 // DISCREPANCY_ALERT | NOTIFICATION | ...
  payload     Json
  status      OutboxStatus @default(PENDING)
  attempts    Int          @default(0)
  availableAt DateTime     @default(now())           // earliest time the relay may pick this up
  createdAt   DateTime     @default(now())
  processedAt DateTime?
  @@index([status, availableAt])                     // relay scan (Req 25.1-25.3)
  @@index([tenantId])
}

model Setting {
  id        String     @id @default(uuid())
  tenantId  String
  clientId  String?                                  // null = tenant-wide default; set = per-client override
  key       SettingKey                               // e.g. SHORTFALL_THRESHOLD (Req 10.6)
  valueInt  Int?
  valueStr  String?
  createdAt DateTime   @default(now())
  updatedAt DateTime   @updatedAt
  deletedAt DateTime?
  @@unique([tenantId, clientId, key])
  @@index([tenantId])
}
```

### Data Model Notes

- **CountEntry vs LotItem roll-up.** `CountEntry` is the normalized, append-only source of truth for every per-item, per-stage count (one row per recorded quantity, carrying its `idempotencyKey` and `recordedByUserId`). The `stageNCount` columns on `LotItem` are a denormalized **read optimization** recomputed from the latest non-superseded `CountEntry` rows for that `(lotItem, stage)`. Re-submission (Req 12.6) inserts a new `CountEntry` that points the prior entry's `supersededById` at it, preserving full history while the roll-up reflects the current value.
- **Outbox.** Alert/notification-producing events insert an `Outbox` row inside the same Prisma transaction as the domain change (Req 25.1). The relay worker scans `(status, availableAt)` for `PENDING` rows and enqueues BullMQ jobs; `attempts`/`availableAt` drive retry backoff (Req 25.2, 25.3).
- **Setting.** `Shortfall_Threshold` is no longer hardcoded — it is stored as a `Setting` row keyed by `SHORTFALL_THRESHOLD`, with an optional per-client override (`clientId`) falling back to the tenant-wide default (Req 10.6). Media size limit and signed-URL TTL are likewise configurable settings (Req 21.3, 21.4).
- **Version Token.** `Lot.version` and `LotItem.version` implement optimistic concurrency for offline sync: each modification increments `version`, and a synchronized entry whose captured base version differs is rejected as a conflict (Req 16.7, 16.8).
- **Declared FK relations.** `itemTypeId` on `Discrepancy`, `Defect`, `PendingItem`, and `Investigation` are declared relations to `ItemTypeCatalog`, ensuring referential integrity for analytics and Client 360 joins.

## Tenant Isolation & RLS

Two-axis isolation is the system's most important non-functional guarantee (Requirement 3) and is enforced at the database, independent of application code correctness. Every table is scoped by **Operator Tenant** (`tenantId`) always, and **Client Scope** (`clientId`) additionally for non-Admin Worker roles.

### Session-Variable Pattern (parameterized, role-aware)

Every data operation runs inside a Prisma interactive transaction that first sets transaction-local Postgres session variables using **parameterized** `set_config`, then performs queries. RLS policies read those variables. The wrapper is `runInContext`, which carries the full request context (tenant, role, and the worker's authorized client scope):

```typescript
// apps/api/src/prisma/context.service.ts
type RequestContext = {
  tenantId: string;
  role: 'ADMIN' | 'DELIVERY_BOY' | 'TAGGER' | 'PACKER';
  clientScope?: string[]; // authorized client ids; required for Worker roles
};

async runInContext<T>(ctx: RequestContext, fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  if (!ctx?.tenantId) throw new ForbiddenException('NO_TENANT_CONTEXT'); // Req 3.7
  const isWorker = ctx.role !== 'ADMIN';
  if (isWorker && (!ctx.clientScope || ctx.clientScope.length === 0)) {
    throw new ForbiddenException('NO_TENANT_CONTEXT'); // Worker without client scope (Req 3.7)
  }
  // CSV of UUIDs, parsed back with string_to_array in the policy
  const clientScopeCsv = (ctx.clientScope ?? []).join(',');
  return this.prisma.$transaction(async (tx) => {
    // Parameterized set_config — NO string interpolation (SQL-injection safe).
    // The third argument `true` makes the setting LOCAL to this transaction only.
    await tx.$queryRaw`select set_config('app.tenant_id', ${ctx.tenantId}, true)`;
    await tx.$queryRaw`select set_config('app.role', ${ctx.role}, true)`;
    await tx.$queryRaw`select set_config('app.client_scope', ${clientScopeCsv}, true)`;
    return fn(tx);
  });
}
```

Because the settings are transaction-local (`set_config(..., true)`), they cannot bleed across requests or pooled connections, and values are bound as parameters rather than interpolated, eliminating the prior `$executeRawUnsafe` injection surface.

### RLS Policy Pattern (role-aware, applied to every table)

Policies always scope by tenant; Worker roles add a client-scope predicate, while the Admin role scopes by tenant only (enabling cross-client aggregation). This is implemented with role-aware policies that branch on `app.role`:

```sql
-- prisma/rls/002_policies.sql  (representative; repeated per client-owned table)
ALTER TABLE "Lot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Lot" FORCE ROW LEVEL SECURITY;     -- applies even to table owner

-- Admin: tenant-only scope (aggregate across all clients in the operator tenant)
CREATE POLICY lot_admin ON "Lot"
  USING      (current_setting('app.role') = 'ADMIN'
              AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN'
              AND "tenantId" = current_setting('app.tenant_id')::uuid);

-- Worker: tenant scope AND client scope (only assigned clients)
CREATE POLICY lot_worker ON "Lot"
  USING      (current_setting('app.role') <> 'ADMIN'
              AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(current_setting('app.client_scope'), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN'
              AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(current_setting('app.client_scope'), ',')::uuid[]));
```

- **Tenant axis (always):** every policy requires `tenantId = current_setting('app.tenant_id')` — no role can read or write another operator tenant's rows (Req 3.2, 3.4, 3.9).
- **Client axis (Workers):** the `lot_worker` policy additionally requires `clientId = ANY(app.client_scope)`, so a Worker can never see or modify a client outside its authorized scope (Req 3.3, 3.5, 3.9).
- **Admin aggregation:** `lot_admin` omits the client predicate, so Admin reads, dashboards, and analytics span all clients within the tenant (Req 3.4).
- **`WITH CHECK`** on both policies rejects writes that set `tenantId` or `clientId` outside the authorized context — satisfies 3.8 (cannot change tenant/client scope).
- **`FORCE ROW LEVEL SECURITY`** ensures the application DB role is always subject to policies.
- Tenant-only tables (e.g., `AuditLog`, `Outbox`, `AnalyticsDailyRollup`) carry only the tenant predicate; they are Admin/system-scoped and have no per-client read path for Workers.
- Soft-deleted rows (`deletedAt IS NOT NULL`) are excluded at the application/repository layer via a global Prisma middleware adding `deletedAt: null` to read filters — satisfies 3.6; storage is retained.
- If `app.tenant_id` (or, for a Worker, `app.client_scope`) is unset, `current_setting` raises, the transaction fails closed, and the API maps it to an authorization error returning zero records — satisfies 3.7.

### Isolation Across Joins and Aggregates

Because RLS is enforced per physical table, every joined table in a multi-table query is independently filtered to the session tenant (and, for Workers, the session client scope); aggregates compute only over visible rows. Admin aggregate/multi-client queries therefore span exactly one operator tenant and never leak across tenants, while Worker queries additionally never leak across clients. This underpins the cross-client + cross-tenant non-leakage property (3.9).

| Req | Mechanism |
| --- | --- |
| 3.1 non-null tenantId + clientId on client-owned records | `tenantId UUID NOT NULL` on all models; `clientId` on every client-owned model |
| 3.2 RLS on every table filters by tenant | `ENABLE/FORCE RLS` + tenant predicate in every policy |
| 3.3 Worker reads/writes restricted to assigned clients | `lot_worker` policy `clientId = ANY(app.client_scope)` |
| 3.4 Admin reads across all clients within tenant, never other tenants | `lot_admin` tenant-only policy (no client predicate) |
| 3.5 cross-scope access denied, record unchanged | policy yields 0 rows -> service maps to 403 |
| 3.6 soft-delete hidden, retained | Prisma read middleware `deletedAt: null` |
| 3.7 no tenant/client context -> deny, 0 rows, error | `runInContext` guard + failing `current_setting` |
| 3.8 cannot change tenantId/clientId out of scope | `WITH CHECK` on both policies |
| 3.9 cross-client + cross-tenant non-leakage property | emergent from role-aware per-table RLS (PBT-verified) |

## Reliable Asynchronous Processing

Operational events (discrepancy alerts, notifications, analytics rollups) must not be lost when a process restarts (Requirement 25). The system uses a **transactional outbox** drained into a **BullMQ** job queue, coordinated by an **in-process domain-event bus** — all inside the modular monolith (NOT microservices).

### Components

- **In-process domain-event bus** — implemented with NestJS `EventEmitter` (or `@nestjs/cqrs` events-only). Domain modules emit events such as `Stage3Recorded`, `ShortfallDetected`, and `DiscrepancyRecorded`. Handlers run synchronously within the same request to trigger reconciliation, auto-investigation creation, and outbox writes. This is in-process coordination only; the deployable remains a single app.
- **Transactional Outbox (`outbox/`)** — when a domain change must produce an alert or notification, the handler writes an `Outbox` row (`status = PENDING`) inside the SAME Prisma transaction as the domain change (Req 25.1). Either both commit or neither does, so no alert is ever lost or orphaned.
- **Outbox relay worker (`outbox/outbox-relay.worker.ts`)** — polls (or listens via `LISTEN/NOTIFY`) for `PENDING` rows ordered by `availableAt`, marks them `PROCESSING`, and enqueues a corresponding BullMQ job. On success the row becomes `DONE` (`processedAt` set); on failure `attempts` increments and `availableAt` is pushed out for backoff.
- **BullMQ job queue (`jobs/`)** — runs on the existing Redis (Memorystore in prod). Processors deliver notifications through the WhatsApp -> SMS -> web push chain with retries (Req 25.2). Jobs are durable in Redis, so an interrupted job resumes after a process restart rather than being lost (Req 25.3).

### Flow

```mermaid
sequenceDiagram
  participant SVC as Domain Service
  participant TX as Prisma Transaction
  participant PG as PostgreSQL (Outbox + domain rows)
  participant RELAY as Outbox Relay
  participant BULL as BullMQ (Redis)
  participant PROC as Notification Processor
  participant CH as WhatsApp/SMS/Push

  SVC->>TX: record discrepancy (domain change)
  TX->>PG: INSERT Discrepancy + INSERT Outbox(PENDING) [same tx]
  PG-->>TX: commit (both or neither)
  RELAY->>PG: SELECT PENDING ORDER BY availableAt
  RELAY->>PG: UPDATE Outbox SET status=PROCESSING
  RELAY->>BULL: enqueue notification job
  BULL->>PROC: deliver job (survives restart)
  PROC->>CH: WhatsApp -> SMS -> web push (retries)
  PROC-->>RELAY: success
  RELAY->>PG: UPDATE Outbox SET status=DONE, processedAt=now()
```

### Analytics Rollup as a Scheduled Job

The analytics daily rollup (Req 18) runs as a **repeatable** BullMQ job (`analytics/rollup.processor.ts`) on a daily schedule (Req 25.4). It is **incremental** — it processes only the delta since the last successful rollup watermark rather than recomputing all history — and is implemented with hand-written raw SQL via Prisma `$queryRaw` for the aggregations, writing `AnalyticsDailyRollup` rows. Because it is a durable queued job, a restart mid-run resumes without losing the schedule.

## Four-Stage Count State Machine & Nine-Stage Lot Lifecycle

### Count Workflow State Machine (Req 12)

The count workflow is enforced separately from lot status. Each stage may only run when its predecessor is complete, and a discrepancy block prevents advancement.

```mermaid
stateDiagram-v2
  [*] --> Stage1
  Stage1 --> Stage2 : Stage1 complete & not blocked
  Stage2 --> Stage3 : Stage2 complete & not blocked
  Stage3 --> Stage4 : Stage3 complete & not blocked
  Stage4 --> [*]

  state "Blocked (discrepancy)" as Blocked
  Stage2 --> Blocked : discrepancy recorded (Req 12.3)
  Blocked --> Stage2 : Admin acknowledges alert (Req 12.5)

  note right of Blocked
    Next-stage submissions rejected
    with discrepancy-block error (Req 12.4)
  end note
```

Rules implemented in `count-stage.machine.ts`:
- **Order enforcement (12.1, 12.2):** a submission for stage *N* checks that stage *N-1* is complete; otherwise rejects with a workflow-violation error naming the required preceding stage. No values are persisted for the rejected stage.
- **Discrepancy block (12.3, 12.4):** recording any discrepancy sets `Lot.blocked = true` and raises an Admin_Alert within 5s (async dispatch with a guaranteed enqueue before responding). While blocked, the next stage is rejected with a discrepancy-block error.
- **Acknowledgement (12.5):** an Admin acknowledge action clears `blocked` and permits advancement.
- **Re-submission (12.6):** re-submitting a stage whose successor is not yet complete replaces prior values for that stage and re-runs discrepancy detection.

### Stage-by-Stage Behavior

```mermaid
flowchart LR
  S1["Stage 1 Pickup<br/>GPS+signature+sig req<br/>create Lot COLLECTED"] --> S2["Stage 2 Tagging<br/>expected vs actual<br/>classify diffs / defects"]
  S2 -->|no discrepancy| TAGGED["Lot -> TAGGED"]
  S2 -->|discrepancy| HOLD["stay COLLECTED, block,<br/>await Admin ack"]
  TAGGED --> WASH["WASHED->DRYING->IRONED<br/>(ops transitions)"]
  WASH --> S3["Stage 3 Packing<br/>3-way reconcile<br/>net shortfall + attribution<br/>auto-investigation"]
  S3 --> PACKED["Lot -> PACKED, slip generated"]
  PACKED --> READY["READY"]
  READY --> S4["Stage 4 Delivery<br/>GPS+signature<br/>classify shortfalls"]
  S4 -->|all match| DELIVERED["DELIVERED"]
  S4 -->|missing/deferred| DP["DELIVERED-with-pending"]
  DELIVERED --> COMPLETED
  DP -->|all resolved| COMPLETED
```

### Nine-Stage Lot Lifecycle (Req 13)

```mermaid
stateDiagram-v2
  [*] --> COLLECTED
  COLLECTED --> TAGGED
  TAGGED --> WASHED
  WASHED --> DRYING
  DRYING --> IRONED
  IRONED --> PACKED
  PACKED --> READY
  READY --> DELIVERED
  DELIVERED --> COMPLETED

  note right of COMPLETED
    Blocked while DELIVERED-with-pending
    has unresolved items (Req 13.5)
  end note
```

- **Forward by exactly one (13.1, 13.2):** transitions advance one step; skipping is rejected, current status retained.
- **Backward override (13.3, 13.4):** only Admin; requires a 10-500 char reason; recorded in Audit_Log; non-Admin attempts rejected with authorization error.
- **History (13.6):** every accepted transition appends a `LotStatusHistory` row (from, to, actingUser, UTC timestamp).
- **DELIVERED-with-pending (11.6, 11.7, 13.5):** `deliveredPending` flag blocks COMPLETED until all `PendingItem` rows resolve.

### Stage-Interval Attribution (Req 10.4)

At Stage 3, per-item net shortfall = `max(stage1 - stage3, 0)`. Loss is attributed:
- **Pickup-to-Tagging interval** receives `max(stage1 - stage2, 0)`.
- **Tagging-to-Packing interval** receives `max(stage2 - stage3, 0)`.

If lot net shortfall exceeds the configured `Shortfall_Threshold` (read from the `Setting` model, with optional per-client override — Req 10.6), exactly one Investigation is auto-created recording per-item shortfall quantities and their attribution. Reconciliation and auto-investigation are driven by the `ShortfallDetected` domain event (see Reliable Asynchronous Processing).

## Offline Sync

The worker PWA must capture Stage 1 and Stage 4 counts without connectivity and synchronize without duplicates, with optimistic-concurrency conflict detection and a media upload path that never blocks count sync (Requirement 16).

### Two Independent Queues

Count data and media are synchronized through **two independent queues** so that a large or failing media upload never blocks count synchronization (Req 16.9):

- **Count-data queue** (`offline/queue-repo.ts`, drained by `pwa/sync-queue.ts`) — Stage 1/4 count entries, each with an `idempotencyKey`, a recorded UTC timestamp, and the captured **base version token** of the target record.
- **Media-upload queue** (`offline/media-queue.ts`) — photos and signatures uploaded directly to GCS via **resumable signed upload URLs**, decoupled from count sync and retried independently. The count entry references the media by id; the count can sync even if its media is still uploading.

### Offline Capture and Sync Flow

```mermaid
sequenceDiagram
  participant U as Worker
  participant SW as Service Worker / sync-queue
  participant IDB as IndexedDB (countQueue)
  participant MQ as IndexedDB (mediaQueue)
  participant GCS as GCS (signed upload URL)
  participant API as Sync API
  participant DB as PostgreSQL

  U->>IDB: Save count draft + idempotencyKey + baseVersion + UTC ts (offline)
  U->>MQ: Save photo/signature blob (offline)
  Note over IDB: state = PENDING, retries = 0
  SW-->>SW: detect connectivity restored
  par media upload (independent)
    SW->>GCS: resumable upload (retries; does not block counts)
  and count sync
    SW->>IDB: read entries ascending by UTC timestamp
    loop each entry (within 30s of reconnect)
      SW->>API: POST /sync (Idempotency-Key, payload, baseVersion)
      alt first apply & version matches
        API->>DB: upsert by (tenantId, idempotencyKey); bump version
        DB-->>API: created
        API-->>SW: 201 APPLIED
        SW->>IDB: mark APPLIED
      else duplicate key
        API-->>SW: 200 (no-op, same result)
        SW->>IDB: mark APPLIED
      else version mismatch (optimistic concurrency)
        API-->>SW: 409 SYNC_VERSION_CONFLICT
        SW->>IDB: mark CONFLICT (retain server state)
      else server-state conflict
        API-->>SW: 409 SYNC_CONFLICT
        SW->>IDB: mark CONFLICT (retain server state)
      else transient failure
        API-->>SW: 5xx
        SW->>IDB: retries++ (retry up to 5, then FAILED)
      end
    end
  end
```

### Design Details

- **Idempotency key (16.1, 16.3, 8.9):** the client generates a UUID per entry. The server `upsert` is keyed on the unique `(tenantId, idempotencyKey)` constraint on `Lot` (Stage 1) and on `CountEntry` (counts), so repeated application produces identical state — the idempotence property (16.4).
- **Optimistic concurrency (16.7, 16.8):** each syncable record carries a `version` token; each offline entry captures the base `version` it was derived from. The sync endpoint compares the captured base version with the current server `version`; on mismatch it rejects with `409 SYNC_VERSION_CONFLICT`, retains server state, and surfaces the conflict. On success it increments `version`.
- **Ordering (16.2):** the count queue is drained in ascending UTC timestamp order, beginning within 30 seconds of reconnect (Workbox Background Sync + an online listener).
- **Conflict (16.5):** if server state otherwise changed after the local record (e.g., lot already advanced), the server returns `409 SYNC_CONFLICT`; the entry is marked `CONFLICT`, server state retained, and surfaced to the worker.
- **Retry (16.6):** transient failures retry with the same idempotency key up to 5 times (exponential backoff); after exhaustion the entry is marked `FAILED` requiring manual retry.
- **Separate media upload (16.9):** media blobs sync via the independent resumable upload queue using GCS signed upload URLs; a failed or large media upload retries on its own schedule and never blocks the count-data queue.
- **Storage:** IndexedDB holds four object stores — `countQueue` (pending count submissions with retry counters + base version), `mediaQueue` (pending resumable media uploads), `drafts` (in-progress forms), and `cache` (read models for offline display).

## Auth & RBAC

### Authentication (Req 1)

```mermaid
flowchart TD
  subgraph Admin
    A1["POST /auth/login<br/>email+password"] --> A2["verify Argon2id hash"]
    A2 --> A3["issue access(15m, in memory)<br/>+ refresh(7d, httpOnly cookie)"]
  end
  subgraph Worker
    W0["POST /auth/otp/request<br/>phone"] --> WIP{per-IP rate<br/>limit ok?}
    WIP -->|no| WIPX["reject 429 OTP_IP_THROTTLED (Req 1.14)"]
    WIP -->|yes| W2{phone registered?}
    W2 -->|no| W3["timing-equivalent response,<br/>no OTP sent (Req 1.8)"]
    W2 -->|yes| W4["gen 6-digit OTP, TTL 5m<br/>store in Redis"]
    W4 --> W5["send WhatsApp -> SMS fallback (Req 1.2)"]
    W6["POST /auth/otp/verify"] --> W7{valid & not expired?}
    W7 -->|no| W8["generic auth error (Req 1.4)<br/>count failures"]
    W7 -->|yes| W9["issue access(15m) + refresh(7d cookie)"]
    W8 --> W10{>=5 fails / 15m?}
    W10 -->|yes| W11["lock 15m (Req 1.9)"]
  end
  R1["POST /auth/refresh<br/>(refresh cookie + CSRF token)"] --> R2{token current<br/>in family?}
  R2 -->|reused/rotated-out| RX["reject 401 REFRESH_REUSE_DETECTED<br/>revoke whole token family (Req 1.12)"]
  R2 -->|valid| R3["rotate: issue new access(15m)<br/>+ new refresh, invalidate old (Req 1.5,1.11)"]
  L1["POST /auth/logout"] --> L2["revoke refresh family in Redis (Req 1.10)"]
```

- Access tokens: JWT, 15-minute expiry, held **in memory only** on the client. Refresh tokens: 7-day expiry, delivered in an **httpOnly + Secure + SameSite** cookie (never in local storage), stored hashed server-side with a Redis-backed token-family index (Req 1.13).
- **CSRF protection:** because refresh uses a cookie, the refresh and other cookie-authenticated mutating endpoints require a CSRF token (double-submit cookie / header pattern) (Req 1.13).
- **Refresh rotation & reuse detection:** each refresh is one-time-use — using it issues a new refresh token and invalidates the presented one (Req 1.11). Presenting an already-rotated-out token is treated as theft: the request is rejected and the entire **Token Family** is revoked (Req 1.12).
- OTP: 6 digits, 5-minute TTL in Redis; WhatsApp-first with SMS fallback; generic error never reveals expired-vs-mismatch (1.4); 5-failure/15-min per-phone lockout (1.9); unregistered phone never receives an OTP and is handled with a timing-equivalent response to prevent enumeration (1.8); **per-IP (source network identifier) rate limit** on `otp/request` in addition to the per-phone lockout (1.14).
- Expired/invalid access tokens on protected endpoints -> 401 (1.6).

### Role-Based Access Control (Req 2)

A permission matrix maps role to allowed actions; enforced at three layers (route guard, service, RLS):

| Role | Allowed |
| --- | --- |
| DELIVERY_BOY | Stage_1 / Stage_4 count ops; denied Admin portal (2.3) |
| TAGGER | Stage_2 count, discrepancy classification, defect flagging (2.4) |
| PACKER | Stage_3 count, three-way reconciliation (2.5) |
| ADMIN | clients, schedules, orders, analytics, settings, complaints, reports (2.6) |

Unauthorized actions -> authorization error (2.2). The `@Roles()` decorator + `RolesGuard` handle the route layer; services re-check role + ownership; RLS guarantees data scope.

## API Design

REST, JSON, versioned under `/api/v1`. All mutating endpoints accept an `Idempotency-Key` header where relevant. Errors use RFC 7807 problem+json.

| Module | Method & Path | Purpose | Req |
| --- | --- | --- | --- |
| auth | `POST /auth/login` | Admin email/password login | 1.1 |
| auth | `POST /auth/otp/request` | Worker OTP request | 1.2,1.8 |
| auth | `POST /auth/otp/verify` | Worker OTP verify | 1.3,1.4,1.9 |
| auth | `POST /auth/refresh` | Refresh access token | 1.5 |
| auth | `POST /auth/logout` | Revoke refresh token | 1.10 |
| clients | `POST /clients` | Create client (wizard) | 4.1 |
| clients | `GET /clients?type=&active=&q=` | Roster search/filter | 4.2 |
| clients | `PUT /clients/:id/item-columns` | Configure item columns | 4.3,6.2 |
| clients | `PUT /clients/:id/schedule` | Set two weekdays | 4.4 |
| clients | `POST /clients/:id/deactivate` | Deactivate (retain history) | 4.6 |
| clients | `GET /clients/:id/360` | Client 360 view | 4.7 |
| schedules | `GET /schedules/week?date=` | Weekly master calendar | 5.1,5.2 |
| schedules | `GET /schedules/day?date=` | Daily route view | 5.3 |
| schedules | `POST /schedules/holidays` | Mark holiday | 5.4 |
| item-catalog | `POST /item-types` / `GET /item-types` | Manage catalog | 6.1 |
| bags | `POST /clients/:id/bags` | Assign bag (Hostel/PG only) | 7.1,7.2,7.4 |
| bags | `PATCH /bags/:id/status` | Activate/Inactivate | 7.7 |
| bags | `GET /clients/:id/bag-totals` | Per-bag + per-client totals | 7.8 |
| counts | `POST /lots/stage1` | Stage 1 pickup (creates Lot) | 8.* |
| counts | `POST /lots/:id/stage2` | Stage 2 tagging | 9.* |
| counts | `POST /lots/:id/stage3` | Stage 3 packing + reconcile | 10.* |
| counts | `GET /lots/:id/packing-slip` | Generate packing slip | 10A |
| counts | `POST /lots/:id/stage4` | Stage 4 delivery | 11.* |
| lots | `GET /lots?status=` | Queues (Tagger/Packer ordering) | 9.1,10.1 |
| lots | `POST /lots/:id/transition` | Lifecycle transition (+override) | 13.* |
| lots | `POST /lots/:id/ack-discrepancy` | Admin acknowledge block | 12.5 |
| investigations | `POST /investigations` `PATCH /investigations/:id/status` | Manage cases | 14.* |
| complaints | `POST /complaints` `PATCH /complaints/:id/status` | Manage complaints | 15.* |
| sync | `POST /sync` | Batch offline sync (idempotent, version-checked) | 16.* |
| dashboard | `GET /dashboard` | KPIs + today schedule + alerts | 17.* |
| analytics | `GET /reports/:type` `GET /reports/:type/export?fmt=csv|pdf` | Reports + export | 18.* |
| media | `POST /media/upload-url` | Issue resumable signed upload URL (type/size checked) | 21.3 |
| media | `POST /media` `GET /media/:id/url` | Register upload + bounded-TTL signed read URL | 21.* |
| audit | `GET /audit` | Read-only audit log | 20.* |

## Frontend Architecture

A single Vite React app serves both the Admin portal and the worker PWA, routed by role after login.

- **Data fetching:** TanStack Query for server state (caching, background refetch powering dashboard auto-refresh, Req 17.4); query keys are tenant-scoped.
- **Client state:** Zustand stores for auth/session (access token kept **in memory only**; refresh token lives in an httpOnly cookie the script cannot read — Req 1.13), theme (dark mode, Req 24.4), and sync status.
- **Forms & validation:** React Hook Form with `@bls/shared` Zod resolvers, so frontend validation matches backend exactly (count ranges, required signature, etc.).
- **PWA & offline:** Vite PWA plugin + Workbox for precache and Background Sync; an IndexedDB (`idb`) **count-data queue** holds Stage 1/4 entries (with captured base version) offline and drains on reconnect, and a **separate media-upload queue** uploads photos/signatures via resumable GCS signed URLs independently (Req 16.9).
- **Charts:** Recharts for analytics dashboards and reports (TAT, workload heatmap, discrepancies).
- **UI:** Tailwind + shadcn/ui; calendar entries color-coded by client type (Amber/Teal/Blue/Green/Orange — Req 5.2); count grid recomputes grand total within 1s (Req 8.2).
- **Localization:** all timestamps rendered in Asia/Kolkata from UTC; currency rendered as INR from paise (Req 24).
- **Capture:** signature pad and camera photo capture components feed the media upload + signed-URL flow.

## Notifications

Internal-only delivery (Requirement 19): notifications go to Admin and relevant Worker recipients, never to Clients (19.1, 19.2).

```mermaid
flowchart LR
  EVT["Admin_Alert raised"] --> WP{web push subscribed?}
  WP -->|yes| PUSH["deliver web push (Req 19.4)"]
  EVT --> WA["try WhatsApp (Req 19.3)"]
  WA -->|fail| SMS["fallback SMS"]
  WA -->|ok| DONE["delivered"]
  SMS --> DONE
```

A `Notification` record tracks channel, attempt result, and `deliveredVia`. Recipients are resolved only from User (Admin/Worker) records — there is no client contact channel in the notification path. Delivery is driven by the **transactional outbox + BullMQ** pipeline (see Reliable Asynchronous Processing): the triggering event writes an `Outbox` row in its transaction, the relay enqueues a job, and the notification processor performs the WhatsApp -> SMS -> web push attempts with durable retries that survive process restarts (Req 25).

## Security

| Concern | Design | Req |
| --- | --- | --- |
| Password storage | Argon2id hashing for Admin passwords | 1.7 |
| Token storage | Access token in memory; refresh token in httpOnly + Secure + SameSite cookie (never local storage); CSRF token for cookie-authenticated requests | 1.13 |
| Refresh rotation & reuse detection | One-time-use refresh rotation; reuse of a rotated-out token revokes the whole Token Family | 1.11,1.12 |
| OTP abuse prevention | Per-phone 5-fail/15-min lockout + per-IP rate limit on `otp/request`; timing-equivalent handling of unregistered phones to prevent enumeration | 1.8,1.9,1.14 |
| Two-axis isolation | Role-aware Postgres RLS (tenant always + client for Workers) + `WITH CHECK` + forced RLS; parameterized `set_config` (no string interpolation) | 3 |
| Audit trail | Append-only `AuditLog`; UPDATE/DELETE denied by DB trigger + revoked table privileges | 20.1,20.2 |
| Media access | Private GCS bucket; access only via time-limited signed URLs; content-type allowlist + max-size validation on upload; bounded upload/read signed-URL TTLs; expired signed URLs rejected | 21.1,21.2,21.3,21.4 |
| Rate limiting | Redis token-bucket `RateLimitGuard` per client identifier; 429 on exhaustion | 22.1 |
| Backups / PITR | Cloud SQL managed automated daily backups (>=24h) + managed point-in-time recovery | 22.2,22.3 |
| Transport | TLS at Nginx; security headers (HSTS, CSP) via helmet/nginx | — |
| Secrets | GCP Secret Manager; env validated with Zod at boot | — |

Append-only audit enforcement: the application DB role is granted only `INSERT`/`SELECT` on `AuditLog`, and a `BEFORE UPDATE OR DELETE` trigger raises an exception — any modification attempt is denied (20.2).

## Deployment & Infrastructure

The system targets **Google Cloud Platform** in production while keeping a fully containerized local/dev experience.

**Production (GCP managed services):**
- **PostgreSQL on Cloud SQL** — managed automated **daily backups** and **point-in-time recovery** directly satisfy Req 22.2 and 22.3 (no self-managed WAL on a VM). RLS, triggers, and policies are applied via migrations.
- **Redis on Memorystore** — backs OTP/token/rate-limit storage and the BullMQ job queue.
- **App tier on Cloud Run** — zero-downtime rolling deploys and autohealing; horizontally scalable stateless instances. (A managed instance group is an acceptable alternative.) Database access uses the **Cloud SQL connector / a connection pooler** compatible with the per-request RLS transaction pattern (each request runs its own `runInContext` transaction setting transaction-local GUCs).
- **Private GCS bucket** — media objects are private; access is only via bounded-TTL signed URLs (Req 21).
- The outbox relay and BullMQ workers run within the app deployment (modular monolith); durable jobs in Memorystore survive instance restarts (Req 25.3).

**Local / Development:**
- `docker-compose.yml` runs `postgres`, `redis`, `api`, `web`, and `nginx` for a self-contained dev environment that mirrors production behavior (RLS, queues, outbox relay) without managed services.

**Pooler compatibility note:** because isolation relies on transaction-local `set_config(...)` GUCs, the pooler must operate in **transaction** (or session) pooling mode such that each `$transaction` keeps a consistent backend connection for the duration of the request transaction; this preserves the guarantee that session variables never leak across requests.

## Error Handling

A global `AllExceptionsFilter` maps exceptions to RFC 7807 `application/problem+json` with a stable `code`, human message, and `traceId`. The frontend maps codes to localized messages and field-level form errors.

| Code | HTTP | Trigger | Req |
| --- | --- | --- | --- |
| `AUTH_INVALID` | 401 | bad credentials / OTP (generic) | 1.4 |
| `AUTH_LOCKED` | 423 | OTP per-phone lockout active | 1.9 |
| `OTP_IP_THROTTLED` | 429 | per-IP OTP request rate limit exceeded | 1.14 |
| `REFRESH_REUSE_DETECTED` | 401 | rotated-out refresh token reused (family revoked) | 1.12 |
| `TOKEN_INVALID` | 401 | expired/invalid access token | 1.6 |
| `FORBIDDEN_ROLE` | 403 | RBAC denial | 2.2 |
| `NO_TENANT_CONTEXT` | 403 | missing tenant/client-scope context | 3.7 |
| `CROSS_SCOPE` | 403 | cross-tenant or out-of-client-scope access/modify | 3.5,3.8,3.9 |
| `VALIDATION_FAILED` | 422 | Zod/range failures (per-field) | 8.8,9.3,9.4,10.8 |
| `SIGNATURE_REQUIRED` | 422 | missing signature | 8.4,11.3 |
| `GPS_REQUIRED` | 422 | missing GPS at delivery | 11.3 |
| `MEDIA_TYPE_REJECTED` | 422 | media content type not in allowlist | 21.3 |
| `MEDIA_TOO_LARGE` | 422 | media size exceeds configured maximum | 21.3 |
| `WORKFLOW_VIOLATION` | 409 | stage out of order (names prior stage) | 12.2 |
| `DISCREPANCY_BLOCK` | 409 | unacknowledged discrepancy | 12.4 |
| `INVALID_TRANSITION` | 409 | skip/illegal lot/investigation transition | 13.2,14.5 |
| `BAG_INACTIVE` | 422 | count against inactive bag | 7.7 |
| `BAG_NOT_ALLOWED` | 422 | bag on non-Hostel/PG client | 7.2 |
| `TAG_NUMBER_DUPLICATE` | 409 | duplicate bag tag number | 7.4 |
| `SYNC_CONFLICT` | 409 | offline entry conflicts server state | 16.5 |
| `SYNC_VERSION_CONFLICT` | 409 | offline entry base version != server version (optimistic concurrency) | 16.8 |
| `RATE_LIMITED` | 429 | token bucket exhausted | 22.1 |

Validation errors preserve already-entered values by returning field-level detail without discarding the submission payload (8.8, 9.3, 11.3). Idempotent replays return the original success result rather than an error (8.9, 16.3).


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The following properties are derived from the prework analysis and consolidated to remove redundancy. Each is universally quantified and intended for property-based testing (minimum 100 iterations per property). The three explicitly prioritized properties — cross-client + cross-tenant non-leakage, offline-sync idempotence, and packing-slip round-trip — appear first.

### Property 1: Cross-client and cross-tenant non-leakage

*For any* set of records spanning two or more operator tenants and two or more clients, and *for any* authenticated request context: a **Worker** context returns only records whose `tenantId` equals the context tenant AND whose `clientId` is within the worker's authorized client scope; an **Admin** context returns records across all clients of its tenant but never any record of a different operator tenant. This holds for every query shape — single-record, list, bulk, aggregate, or multi-table join (no out-of-scope row appears in any part of the result, including joined tables), and any attempt to read, modify, or delete an out-of-scope record is denied with the targeted record left unchanged.

**Validates: Requirements 3.3, 3.4, 3.5, 3.9**

### Property 2: Offline-sync idempotence

*For any* Stage 1 or Stage 4 entry carrying an idempotency key, applying that entry one time or any number of times (in any interleaving or repetition) produces exactly one Lot/count record for that key and an identical final server state as applying it once.

**Validates: Requirements 8.9, 16.3, 16.4**

### Property 3: Packing-slip round-trip

*For any* Lot with recorded Stage 3 counts, parsing the generated packing slip back into structured data yields per-item quantities exactly equal to the Stage 3 counts used to generate the slip, and the slip includes every Lot_Item.

**Validates: Requirements 10A.1, 10A.2**

### Property 4: Tenant and client write-guard

*For any* write operation that attempts to set or change a record's `tenantId` or `clientId` to a value outside the authenticated context (a different operator tenant, or a client outside a worker's authorized scope), the operation is rejected and any existing record is left unchanged.

**Validates: Requirements 3.8**

### Property 5: Soft-delete invisibility with retention

*For any* set of records with an arbitrary subset marked with a non-null `deletedAt`, application read operations return exactly the non-deleted records while the deleted records remain present in underlying storage.

**Validates: Requirements 3.6**

### Property 6: Grand-total equals sum of item (and bag) counts

*For any* set of per-item count inputs (including per-bag inputs when the client has active bags), the computed grand total equals the arithmetic sum of all per-item counts across all bags.

**Validates: Requirements 8.2, 8.7**

### Property 7: Per-item count range validation

*For any* per-item count value, the Stage 1 submission is accepted if and only if the value is an integer in the range 0 to 9,999 inclusive; otherwise the submission is rejected, the invalid field is identified, and all other entered values are retained.

**Validates: Requirements 8.8**

### Property 8: Net shortfall and stage-interval attribution

*For any* per-item Stage 1, Stage 2, and Stage 3 counts, the per-item net shortfall equals `max(stage1 - stage3, 0)` and the lot net shortfall equals their sum; the Pickup-to-Tagging attribution equals `max(stage1 - stage2, 0)` and the Tagging-to-Packing attribution equals `max(stage2 - stage3, 0)`.

**Validates: Requirements 10.3, 10.4**

### Property 9: Threshold-triggered single investigation

*For any* Lot, exactly one Investigation is created when the lot net shortfall exceeds the configured Shortfall_Threshold, and none is created otherwise.

**Validates: Requirements 10.6**

### Property 10: Stage-order enforcement

*For any* count submission for a stage whose immediately preceding stage is not complete, the submission is rejected, no count values are persisted for the attempted stage, and the error identifies the required preceding stage.

**Validates: Requirements 12.1, 12.2**

### Property 11: Discrepancy block until acknowledgement

*For any* Lot with a recorded but unacknowledged discrepancy, any submission for the next stage is rejected with a discrepancy-block error, and the next stage becomes permitted only after an Admin acknowledgement.

**Validates: Requirements 12.3, 12.4, 12.5**

### Property 12: Forward lot transition by exactly one status

*For any* current Lot status and target status, a forward transition is accepted if and only if the target is the immediate successor in the order COLLECTED, TAGGED, WASHED, DRYING, IRONED, PACKED, READY, DELIVERED, COMPLETED; otherwise the transition is rejected and the current status is retained.

**Validates: Requirements 13.1, 13.2**

### Property 13: Status history append on transition

*For any* accepted Lot status transition, exactly one status-history record is appended containing the previous status, the new status, the acting user identifier, and a UTC timestamp.

**Validates: Requirements 13.6**

### Property 14: Delivery-pending lifecycle

*For any* Stage 4 count where one or more per-item counts are below their Stage 3 reference, every shortfall item must be classified as Missing or Deferred, the Lot enters the DELIVERED-with-pending state, and the Lot transitions to COMPLETED only once all Missing and Deferred items are resolved.

**Validates: Requirements 11.4, 11.6, 11.7, 13.5**

### Property 15: Investigation transition legality

*For any* Investigation status change, the change is accepted if and only if it is one of Open->Investigating, Investigating->Recovered, Investigating->Compensation, Recovered->Closed, or Compensation->Closed; any other transition is rejected and the current status is retained.

**Validates: Requirements 14.2, 14.4, 14.5**

### Property 16: Bag tag-number uniqueness

*For any* set of Bags, creating or updating a Bag with a tag number already assigned to an existing Bag is rejected and all existing Bag records remain unchanged (no two Bags share a tag number).

**Validates: Requirements 7.4**

### Property 17: Bag assignment restricted to Hostel/PG

*For any* Client, a Bag assignment is accepted if and only if the Client's type is Hostel or PG; otherwise it is rejected and the Client record is unchanged.

**Validates: Requirements 7.2**

### Property 18: Bag totals aggregation

*For any* set of per-bag recorded counts for a Client, the per-client total equals the sum of all per-bag totals across both Active and Inactive Bags.

**Validates: Requirements 7.8**

### Property 19: RBAC permission consistency

*For any* (role, action) pair, access is granted if and only if the action belongs to that role's permitted action set, and this holds identically at the route-guard and service layers.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6**

### Property 20: OTP format and expiry

*For any* issued Worker OTP, the OTP is exactly six numeric digits and its expiry timestamp equals its issuance timestamp plus five minutes.

**Validates: Requirements 1.2**

### Property 21: Indistinguishable OTP rejection

*For any* rejected OTP login attempt, whether the cause is expiry or mismatch, the returned authentication error is identical and discloses neither condition.

**Validates: Requirements 1.4**

### Property 22: Refresh-token rotation and reuse detection

*For any* sequence of refresh operations, each successful refresh issues a new refresh token and invalidates the presented token (one-time-use rotation); and *for any* refresh token that has already been rotated out, presenting it again is rejected and every refresh token in that token's family is revoked.

**Validates: Requirements 1.11, 1.12**

### Property 23: Append-only audit on auditable actions

*For any* authentication event, permission-denied event, lot backward override, or data modification, an Audit_Log record is appended capturing the acting user, action, affected record, and UTC timestamp; any attempt to modify or delete an existing Audit_Log record is denied.

**Validates: Requirements 20.1, 20.2**

### Property 24: Notifications never reach clients

*For any* raised Admin_Alert, the resolved recipient set contains only Admin and Worker users and never contains a Client.

**Validates: Requirements 19.1, 19.2**

### Property 25: Outbox at-least-once delivery

*For any* committed alert-producing event, exactly one Outbox row is written within the same database transaction as the triggering change (committed if and only if the domain change commits), and that pending alert is eventually delivered at least once through the job queue with retries on transient failure, surviving a process restart so that the job is never lost.

**Validates: Requirements 25.1, 25.2, 25.3**

### Property 26: Sync queue ordering

*For any* set of locally stored offline entries, synchronization processes them in ascending order of their recorded UTC timestamps.

**Validates: Requirements 16.2**

### Property 27: Optimistic-concurrency conflict detection

*For any* synchronized entry whose captured base version token does not equal the current server version token of the target record, the entry is rejected as a conflict and the existing server state is retained; when the base version matches, the entry is applied and the server version token is incremented.

**Validates: Requirements 16.7, 16.8**

### Property 28: Bounded sync retry

*For any* offline entry whose synchronization fails transiently, the entry is retried at most five times using the same idempotency key, after which it is marked as a sync failure requiring manual retry; an entry that conflicts with changed server state is rejected and the existing server state is retained.

**Validates: Requirements 16.5, 16.6**

### Property 29: Localization round-trips

*For any* UTC timestamp, converting to Asia/Kolkata for display and back yields the original instant; and *for any* monetary amount stored as integer paise, formatting to INR and parsing back yields the original paise value.

**Validates: Requirements 24.1, 24.2, 24.3**

## Testing Strategy

The system uses a layered testing approach combining unit tests, integration tests, end-to-end tests, and property-based tests. Property-based testing IS appropriate here because the core domain contains pure functions and universal invariants (count arithmetic, state machines, serialization, tenant isolation, idempotent sync). UI rendering, infrastructure, and external-provider integration are covered by example/integration/smoke tests instead.

### Property-Based Tests (PBT)

- **Library:** `fast-check` (TypeScript), integrated with Jest.
- **Iterations:** each property test runs a minimum of 100 generated cases.
- **Tagging:** each test references its design property using the format
  `// Feature: bucato-laundry-service, Property {number}: {property_text}`.
- **One test per property:** each of the 29 correctness properties is implemented by a single property-based test with dedicated generators (arbitraries) in `apps/api/test/pbt/generators.ts` for clients, lots, count vectors, bags, version drift, refresh-token chains, and multi-tenant/multi-client datasets.
- **Two-axis isolation (Property 1, 4, 5):** generate randomized multi-tenant **and multi-client** datasets against an ephemeral PostgreSQL instance with role-aware RLS enabled, then assert worker results never cross client scope and no role crosses operator tenants, across single/list/aggregate/join queries.
- **Sync idempotence & concurrency (Property 2, 26, 27, 28):** generate entries and random duplication/reordering/failure schedules plus version drift; assert final state invariance, version-conflict rejection, ordering, and bounded retries.
- **Auth (Property 22):** generate refresh-token chains with replays; assert rotation invalidates prior tokens and reuse revokes the family.
- **Reliable async (Property 25):** generate alert-producing events with forced transaction failures and simulated worker restarts; assert outbox atomicity and at-least-once delivery.
- **Packing slip (Property 3):** generate lots with random Stage 3 counts; assert `parse(generate(lot))` equals the source quantities.
- **Pure-logic properties (6-9, 29):** run in-memory with no I/O for speed.

### Unit Tests

- Focus on specific examples and edge cases: schedule two-weekday validation (4.4), calendar color mapping (5.2), complaint type/status constraints (15.x), KPI math (17.x), CSV export row content (18.3), media content-type allowlist and max-size acceptance/rejection (21.3).
- Cover error-code mapping for each entry in the Error Handling table.

### Integration Tests

- Run against ephemeral PostgreSQL + Redis (Testcontainers/docker-compose) using supertest.
- Verify role-aware RLS behavior end-to-end through the API (tenant + worker client-scope), full four-stage workflow happy path and discrepancy-block path, offline `POST /sync` dedupe/conflict/version-conflict/retry, OTP request/verify with mocked WhatsApp/SMS channels, per-IP OTP throttling (1.14), refresh-token rotation + reuse-detection + httpOnly cookie flags + CSRF requirement (1.11-1.13), transactional outbox + BullMQ delivery with simulated restart (25.1-25.3), incremental daily rollup as a repeatable job (25.4), independent media-upload queue not blocking count sync (16.9), notification channel fallback (WhatsApp->SMS->web push) with mocked providers, media upload + bounded-TTL signed-URL generation and expired-URL rejection with a mocked GCS client (21.3, 21.4), and append-only audit enforcement (DB trigger denies UPDATE/DELETE).

### End-to-End Tests

- Playwright drives the Admin portal and worker PWA flows: client wizard, schedule calendar, Stage 1-4 capture (including signature/GPS capture and offline capture with simulated connectivity loss then reconnect/sync), investigation and complaint lifecycles, and dark-mode rendering.

### Smoke / Configuration Tests

- Verify Cloud SQL managed daily backups and point-in-time recovery are enabled (22.2, 22.3), env validation at boot, that the private GCS bucket rejects public access, and that the daily-rollup repeatable job is registered (25.4).

### Coverage Mapping

| Test type | Primary requirements |
| --- | --- |
| PBT | 1.2, 1.4, 1.11-1.12, 2.x, 3.3-3.9, 7.2, 7.4, 7.8, 8.2, 8.7-8.9, 10.3-10.6, 10A, 11.4-11.7, 12.x, 13.1-13.6, 14.x, 16.2-16.8, 19.1-19.2, 20, 24.1-24.3, 25.1-25.3 |
| Unit | 4.4, 5.2, 6.x, 15.x, 17.x, 18.3, 21.3, error mapping |
| Integration | 1.x (incl. 1.13,1.14), 3.x (role-aware RLS), 9.x, 10.x, 12.x, 16.x (incl. 16.9), 19.3-19.4, 20.x, 21.x, 25.x |
| E2E | 4.x, 5.x, 8.x, 11.x, 17.x, 24.4 |
| Smoke | 22.2, 22.3, 21.x config, 25.4 |
