# Implementation Plan: Bucato Laundry Service Management System (BLS)

## Overview

This plan converts the BLS design into incremental, test-driven coding steps for a
**pnpm-workspace monorepo** (`apps/api` NestJS modular monolith, `apps/web` React 18 + Vite PWA,
`packages/shared` Zod schemas) backed by **PostgreSQL 15 + role-aware RLS**, **Redis 7**, **BullMQ +
transactional outbox**, and **GCS**. In production the data tier runs on managed GCP services
(**Cloud SQL** with managed daily backups + PITR, **Memorystore for Redis**, a **private GCS bucket**,
app tier on **Cloud Run**); `docker-compose` provides the local/dev environment.

The work is organized to follow the explicit milestone build order so each milestone can be
executed end-to-end before the next:

- **M0 Foundation** — monorepo, infra (Cloud SQL/Memorystore/Cloud Run IaC + docker-compose), config, Prisma schema + two-axis RLS, job queue + outbox, auth (rotation/reuse/CSRF/per-IP OTP), RBAC, isolation.
- **M1 Client Catalog** — item catalog, clients, schedules, bags, rate cards, settings.
- **M2 Delivery Boy Field App** — worker PWA, Stage 1 pickup (CountEntry source-of-truth), offline count + media queues, optimistic-concurrency sync, history.
- **M3 Plant (Tagger + Packer)** — Stage 2 tagging, wash pipeline, Stage 3 packing + reconciliation (Setting threshold, ShortfallDetected event) + packing slip.
- **M4 Stage 4 + Investigations** — Stage 4 delivery, lot lifecycle, investigations, complaints.
- **M6 Dashboard + Analytics** — KPI dashboard, Laundry Pulse, incremental scheduled rollups, reports, exports, charts.
- **M7 Hardening + Launch** — audit log, rate limiting, media hardening, notifications via outbox+queue, security review, backups/PITR drill, localization, load/observability.

(M5 Billing is intentionally **skipped** per scope.)

Language: **TypeScript** everywhere. Property-based tests use **fast-check + Jest**, one test per
design property, each annotated `// Feature: bucato-laundry-service, Property {n}: ...`, minimum 100
iterations. Tasks marked with `*` are optional test tasks. Shared PBT arbitraries live in
`apps/api/test/pbt/generators.ts` (created in task 2.3) and are extended by each property test.

---

## Tasks

### M0 — Foundation

- [x] 1. Scaffold monorepo, infrastructure, and shared schema package
  - [x] 1.1 Initialize pnpm workspace monorepo skeleton
    - Create `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.env.example`, `README.md` at repo root
    - Declare `apps/*` and `packages/*` workspaces; add root lint/typecheck/test scripts
    - Create empty `apps/api`, `apps/web`, `packages/shared` workspace folders with their `package.json` + `tsconfig.json`
    - _Requirements: 23.1_

  - [x] 1.2 Author local/dev Docker Compose and container/proxy definitions
    - Create `docker-compose.yml` (postgres:15, redis:7, api, web, nginx) for the self-contained **local/dev** environment and `docker-compose.prod.yml` as a reference
    - Create `infra/docker/api.Dockerfile`, `infra/docker/web.Dockerfile`, `infra/docker/nginx.Dockerfile`
    - Create `infra/nginx/nginx.conf` + `infra/nginx/conf.d/bls.conf` (TLS, gzip, SPA fallback, `/api` proxy, HSTS/CSP headers)
    - Add `infra/scripts/migrate.sh` and `infra/scripts/seed.sh`
    - _Requirements: 22.1, 24.1_

  - [x] 1.3 Author GCP production infrastructure-as-code
    - Create `infra/gcp/cloud-sql.tf` (Cloud SQL PostgreSQL 15 with **managed automated daily backups + point-in-time recovery**), `infra/gcp/memorystore.tf` (Memorystore Redis for OTP/tokens/buckets + BullMQ), `infra/gcp/cloud-run.api.yaml` (Cloud Run service), `infra/gcp/gcs-bucket.tf` (private bucket, signed-URL only)
    - Add `infra/gcp/backup-policy.md` and `infra/gcp/cloudsql-connector.md` documenting Cloud SQL managed PITR and pooler compatibility with per-request RLS transactions
    - _Requirements: 21.1, 22.2, 22.3_

  - [x] 1.4 Implement Zod-validated env/config module for the API
    - Create `apps/api/src/config/env.validation.ts` (Zod schema for all env vars), `configuration.ts`, `config.module.ts`
    - Fail boot on invalid/missing env (DATABASE_URL, REDIS_URL, JWT secrets, GCS, WhatsApp/SMS, VAPID)
    - _Requirements: 1.1, 1.7, 21.1, 22.1_

  - [x] 1.5 Create CI/CD pipeline workflows
    - Add `.github/workflows/ci.yml` (lint, typecheck, unit, integration, PBT), `e2e.yml`, `build-images.yml`, `deploy.yml`
    - Wire migration run step into `deploy.yml`; push images to GCP Artifact Registry
    - _Requirements: 22.2, 22.3_

  - [x] 1.6 Build `@bls/shared` Zod schema package skeleton
    - Create `packages/shared/src/index.ts`, `enums.ts` (Role, ClientType, LotStatus, CountStage, DiscrepancyKind, DefectKind, PendingKind, InvestigationStatus, ComplaintType, ComplaintStatus, BagStatus, MediaKind, SyncState, OutboxStatus, SettingKey)
    - Create `money.ts` (paise helpers), `datetime.ts` (UTC <-> Asia/Kolkata helpers)
    - Create `schemas/` stubs: `auth`, `client`, `bag`, `count`, `lot`, `discrepancy`, `investigation`, `complaint`, `packing-slip`; include `version` (base Version Token) on syncable count payloads
    - _Requirements: 24.1, 24.2, 24.3_

- [x] 2. Define data model, two-axis RLS, and isolation
  - [x] 2.1 Author Prisma schema for all tables and generate initial migration
    - Create `apps/api/prisma/schema.prisma` with every model + enum from the design (User, Client, ClientSchedule, ClientItemColumn, ItemTypeCatalog, ClientBag, Lot, LotItem, CountEntry, LotStatusHistory, Signature, MediaFile, Discrepancy, Defect, PendingItem, Investigation, InvestigationEvent, RateCard, Complaint, Notification, AuditLog, AnalyticsDailyRollup, Machine, Outbox, Setting)
    - Add non-null `tenantId` (Operator Tenant) on every model AND `clientId` (Client Scope) on every client-owned model (Lot, LotItem, CountEntry, LotStatusHistory, Signature, MediaFile, Discrepancy, Defect, PendingItem, etc.)
    - Add `version Int @default(0)` optimistic-concurrency Version Token on `Lot` and `LotItem`
    - Add new `CountEntry` (normalized per-item/per-stage source of truth with `idempotencyKey`, `recordedByUserId`, `supersededById`), `Outbox` (status/attempts/availableAt), and `Setting` (key/valueInt/valueStr, optional per-client override) models; move Shortfall_Threshold into `Setting` (`SHORTFALL_THRESHOLD`)
    - Add declared FK relations for `itemTypeId` on `Discrepancy`, `Defect`, `PendingItem`, and `Investigation` to `ItemTypeCatalog`
    - Apply conventions: UUID v4 PKs, `createdAt/updatedAt`, nullable `deletedAt`, BigInt paise, timestamptz, indexes/unique constraints (`@@unique([tenantId, idempotencyKey])` on Lot and CountEntry, `@@unique([tagNumber])`, Outbox `@@index([status, availableAt])`)
    - Generate initial migration and `apps/api/prisma/seed.ts`
    - _Requirements: 3.1, 10.6, 12.6, 16.7, 24.2, 24.3_

  - [x] 2.2 Enable and enforce role-aware Row-Level Security policies per table
    - Create `apps/api/prisma/rls/001_enable_rls.sql` (`ENABLE` + `FORCE ROW LEVEL SECURITY` on every table)
    - Create `apps/api/prisma/rls/002_policies.sql` with **role-aware** `USING` + `WITH CHECK` policies: Admin policy scopes by `tenantId = current_setting('app.tenant_id')::uuid` only; Worker policy adds `clientId = ANY(string_to_array(current_setting('app.client_scope'), ',')::uuid[])`
    - Tenant-only tables (AuditLog, Outbox, AnalyticsDailyRollup) carry only the tenant predicate; wire RLS SQL into the migration flow
    - _Requirements: 3.2, 3.3, 3.4, 3.7, 3.8_

  - [x] 2.3 Implement Prisma service, context transaction wrapper, and soft-delete middleware
    - Create `apps/api/src/prisma/prisma.service.ts`, `prisma.module.ts`
    - Create `apps/api/src/prisma/context.service.ts` `runInContext({tenantId, role, clientScope}, fn)` that opens an interactive tx and sets `app.tenant_id`, `app.role`, `app.client_scope` via **parameterized `set_config(..., true)`** (NOT `$executeRawUnsafe`); throw `NO_TENANT_CONTEXT` when tenant missing or a Worker has no client scope
    - Add global Prisma read middleware injecting `deletedAt: null`
    - Create `apps/api/test/pbt/generators.ts` with base arbitraries (clients, lots, count vectors, bags, version drift, multi-tenant + multi-client datasets)
    - _Requirements: 3.2, 3.5, 3.6, 3.7_

  - [x]* 2.4 Write property test for cross-client and cross-tenant non-leakage
    - **Property 1: Cross-client and cross-tenant non-leakage** — randomized multi-tenant + multi-client datasets on ephemeral Postgres with role-aware RLS; assert Worker results stay within client scope, Admin spans clients but never crosses tenants, across single/list/aggregate/join queries; out-of-scope read/modify/delete denied with target unchanged
    - **Validates: Requirements 3.3, 3.4, 3.5, 3.9**

  - [x]* 2.5 Write property test for tenant and client write-guard
    - **Property 4: Tenant and client write-guard** — writes attempting a foreign `tenantId` or out-of-scope `clientId` are rejected, existing records unchanged
    - **Validates: Requirements 3.8**

  - [x]* 2.6 Write property test for soft-delete invisibility with retention
    - **Property 5: Soft-delete invisibility with retention** — reads exclude `deletedAt` rows while storage retains them
    - **Validates: Requirements 3.6**

- [x] 3. Implement job queue and transactional outbox infrastructure
  - [x] 3.1 Implement BullMQ queue setup on Redis
    - Create `apps/api/src/modules/jobs/` (`jobs.module.ts`, `queue.config.ts` BullMQ connection to Redis/Memorystore, `notification.processor.ts` stub, `scheduler.ts` for repeatable jobs)
    - Configure durable jobs with retry/backoff that survive process restart
    - _Requirements: 25.2, 25.3_

  - [x] 3.2 Implement transactional outbox writer and relay worker
    - Create `apps/api/src/modules/outbox/` (`outbox.module.ts`, `outbox.service.ts` writing an `Outbox` row inside the same Prisma transaction as the domain change, `outbox-relay.worker.ts` draining `PENDING` rows ordered by `availableAt` into BullMQ with attempts/backoff)
    - _Requirements: 25.1, 25.2, 25.3_

  - [x] 3.3 Implement in-process domain-event bus
    - Create `apps/api/src/common/events/` (event definitions `Stage3Recorded`, `ShortfallDetected`, `DiscrepancyRecorded`; emitter wiring) used by domain modules to trigger reconciliation, auto-investigation, and outbox writes within the modular monolith
    - _Requirements: 25.1_

  - [x]* 3.4 Write property test for outbox at-least-once delivery
    - **Property 25: Outbox at-least-once delivery** — for any committed alert-producing event, exactly one Outbox row is written in the same transaction (committed iff the domain change commits) and is eventually delivered at least once via the queue with retries, surviving a simulated process restart
    - **Validates: Requirements 25.1, 25.2, 25.3**

- [x] 4. Implement authentication (Admin password + Worker OTP)
  - [x] 4.1 Implement token service with rotation and reuse detection
    - Create `apps/api/src/modules/auth/token.service.ts`: JWT access (15m), refresh (7d) stored hashed with a Redis-backed **Token Family** index; one-time-use refresh rotation (issue new refresh, invalidate presented); reuse of a rotated-out token rejected and revokes the whole family; logout revokes the family
    - Create `apps/api/src/modules/auth/strategies/jwt.strategy.ts`
    - _Requirements: 1.1, 1.3, 1.5, 1.6, 1.10, 1.11, 1.12_

  - [x] 4.2 Implement OTP service (6-digit, 5-min TTL, per-phone lockout, per-IP throttle, WhatsApp->SMS)
    - Create `apps/api/src/modules/auth/otp.service.ts`: 6-digit numeric OTP, 5-min Redis TTL, WhatsApp-first with SMS fallback, generic rejection error, 5-failure/15-min **per-phone** lockout, **per-IP (source network identifier) rate limit** on requests, and enumeration-safe timing-equivalent handling of unregistered phones (no OTP sent)
    - _Requirements: 1.2, 1.4, 1.8, 1.9, 1.14_

  - [x] 4.3 Implement auth controller/service with Argon2id, secure cookies, and CSRF
    - Create `apps/api/src/modules/auth/auth.service.ts`, `auth.controller.ts`, `auth.module.ts`
    - Endpoints: `POST /auth/login` (Argon2id verify), `/auth/otp/request`, `/auth/otp/verify`, `/auth/refresh`, `/auth/logout`
    - Deliver refresh token in an **httpOnly + Secure + SameSite** cookie (never local storage), return access token for in-memory client storage, and require a **CSRF token** on cookie-authenticated mutating endpoints
    - Define shared `auth.schema.ts` payloads
    - _Requirements: 1.1, 1.3, 1.5, 1.7, 1.10, 1.13_

  - [x]* 4.4 Write property test for OTP format and expiry
    - **Property 20: OTP format and expiry** — every issued OTP is exactly 6 numeric digits with expiry = issuance + 5 minutes
    - **Validates: Requirements 1.2**

  - [x]* 4.5 Write property test for indistinguishable OTP rejection
    - **Property 21: Indistinguishable OTP rejection** — expiry vs mismatch return an identical auth error
    - **Validates: Requirements 1.4**

  - [x]* 4.6 Write property test for refresh-token rotation and reuse detection
    - **Property 22: Refresh-token rotation and reuse detection** — each successful refresh issues a new token and invalidates the presented one; presenting a rotated-out token is rejected and revokes the entire token family
    - **Validates: Requirements 1.11, 1.12**

  - [x]* 4.7 Write integration tests for auth flows
    - Login, OTP request/verify (mocked WhatsApp/SMS), refresh rotation + reuse detection, logout revocation, per-phone lockout after 5 failures, per-IP throttle, httpOnly cookie flags + CSRF requirement
    - _Requirements: 1.1, 1.3, 1.5, 1.9, 1.10, 1.13, 1.14_

- [x] 5. Implement RBAC and tenancy enforcement layers
  - [x] 5.1 Implement route-guard layer (JWT + roles + decorators)
    - Create `apps/api/src/guards/jwt-auth.guard.ts`, `roles.guard.ts`
    - Create `apps/api/src/common/decorators/` (`@Roles`, `@CurrentUser`, `@TenantId`, `@ClientScope`, `@Idempotent`)
    - Create `apps/api/src/common/pipes/zod-validation.pipe.ts` and `common/filters/all-exceptions.filter.ts` (RFC 7807 + error-code map)
    - _Requirements: 1.6, 2.1, 2.2_

  - [x] 5.2 Implement permission matrix, RBAC service, and tenancy context module
    - Create `apps/api/src/modules/rbac/permissions.ts` (role->action matrix), `rbac.service.ts`, `rbac.module.ts`
    - Create `apps/api/src/modules/tenancy/` (`request-context.ts` carrying `{tenantId, role, clientScope[]}`, `tenancy.service.ts`, `tenancy.module.ts`) resolving tenant + worker client scope from request context
    - Enforce service-layer role + ownership checks reusing the matrix
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.6, 3.3_

  - [x]* 5.3 Write property test for RBAC permission consistency
    - **Property 19: RBAC permission consistency** — (role, action) grant is identical at route-guard and service layers
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6**

- [x] 6. M0 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M1 — Client Catalog

- [x] 7. Implement Item Type Catalog
  - [x] 7.1 Implement item-catalog module
    - Create `apps/api/src/modules/item-catalog/` (`module`, `controller`, `service`): `POST /item-types`, `GET /item-types`
    - Restrict selectable item types for columns to catalog entries
    - _Requirements: 6.1, 6.2_

  - [x]* 7.2 Write unit tests for catalog availability and column restriction
    - Catalog add makes item selectable; column config rejects non-catalog types
    - _Requirements: 6.1, 6.2_

- [x] 8. Implement Client management
  - [x] 8.1 Implement client CRUD, add-client wizard, and roster search/filter
    - Create `apps/api/src/modules/clients/` (`module`, `controller`, `service`): `POST /clients`, `GET /clients?type=&active=&q=`
    - Define `client.schema.ts`; persist Client_Type and the per-client `clientId` (Client Scope == own id)
    - _Requirements: 4.1, 4.2_

  - [x] 8.2 Implement per-client item columns configuration
    - `PUT /clients/:id/item-columns` storing selected catalog item types as ordered count columns
    - _Requirements: 4.3, 6.2_

  - [x] 8.3 Implement two-fixed-weekday recurring schedule assignment
    - `PUT /clients/:id/schedule` enforcing exactly two weekdays (pickup/delivery rows)
    - _Requirements: 4.4_

  - [x] 8.4 Implement Hotel fast-TAT flag and activate/deactivate
    - Allow `fastTat` only for Hotel; `POST /clients/:id/deactivate` excludes from new schedule generation while retaining history
    - _Requirements: 4.5, 4.6_

  - [x] 8.5 Implement Client 360 view service
    - Create `client-360.service.ts` + `GET /clients/:id/360` aggregating profile, schedule, item config, lots, complaints, outstanding issues
    - _Requirements: 4.7_

  - [x]* 8.6 Write unit tests for two-weekday and fast-TAT constraints
    - Reject !=2 weekdays; reject fast-TAT on non-Hotel; deactivation retains history
    - _Requirements: 4.4, 4.5, 4.6_

- [x] 9. Implement Schedule calendar
  - [x] 9.1 Implement schedules module (weekly calendar, daily route, holidays)
    - Create `apps/api/src/modules/schedules/` (`module`, `controller`, `service`): `GET /schedules/week`, `GET /schedules/day`, `POST /schedules/holidays`
    - Color-code entries by Client_Type (Hotel=Amber, Hostel=Teal, School=Blue, PG=Green, Coaching=Orange); holidays excluded from generation
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

  - [x]* 9.2 Write unit tests for color mapping and holiday exclusion
    - Each client type maps to correct color; holiday dates excluded for all clients
    - _Requirements: 5.2, 5.4_

- [x] 10. Implement Bag management
  - [x] 10.1 Implement bags module (assign, tag uniqueness, status, totals)
    - Create `apps/api/src/modules/bags/` (`module`, `controller`, `service`): `POST /clients/:id/bags`, `PATCH /bags/:id/status`, `GET /clients/:id/bag-totals`
    - Restrict assignment to Hostel/PG; enforce global tag-number uniqueness; validate label(1-100)/description(0-500)/tag(1-50); inactive bag rejects new counts; compute per-bag, per-client, and overall totals
    - Define `bag.schema.ts`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.7, 7.8_

  - [x]* 10.2 Write property test for bag tag-number uniqueness
    - **Property 16: Bag tag-number uniqueness** — duplicate tag number rejected, existing bags unchanged
    - **Validates: Requirements 7.4**

  - [x]* 10.3 Write property test for bag assignment restricted to Hostel/PG
    - **Property 17: Bag assignment restricted to Hostel/PG** — accepted iff client type is Hostel or PG
    - **Validates: Requirements 7.2**

  - [x]* 10.4 Write property test for bag totals aggregation
    - **Property 18: Bag totals aggregation** — per-client total equals sum of per-bag totals (Active + Inactive)
    - **Validates: Requirements 7.8**

- [x] 11. Implement Rate Card and Settings storage
  - [x] 11.1 Implement rate card persistence (no invoicing)
    - Create CRUD persistence for `RateCard` (pricePaise) with no invoice generation
    - _Requirements: 23.1, 23.2_

  - [x] 11.2 Implement Setting management module
    - Create `apps/api/src/modules/settings/` (`module`, `controller`, `service`) reading/writing `Setting` rows with tenant-wide defaults + optional per-client overrides for `SHORTFALL_THRESHOLD`, `MEDIA_MAX_BYTES`, `SIGNED_URL_TTL_SECONDS`, and `OTP_IP_RATE_LIMIT`
    - _Requirements: 10.6, 21.3, 21.4_

- [x] 12. M1 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M2 — Delivery Boy Field App

- [x] 13. Build worker PWA shell and today route
  - [x] 13.1 Scaffold React PWA shell with role-aware routing
    - Create `apps/web` Vite app: `main.tsx`, `App.tsx`, `routes.tsx`, `vite.config.ts` (PWA plugin), `manifest.webmanifest`, `theme-provider.tsx`, `tokens.css`
    - Add `lib/api-client.ts` (cookie-based auth refresh + CSRF header + Idempotency-Key header), `lib/query-client.ts`, `stores/auth.store.ts` (access token in memory only), `hooks/use-auth.ts`, `use-online-status.ts`, `use-geolocation.ts`, `use-idempotency-key.ts`
    - _Requirements: 1.6, 1.13, 24.4_

  - [x] 13.2 Build today route and client cards
    - Create `features/worker/delivery-boy` today view with client cards: tap-to-call and Google Maps deep link
    - _Requirements: 5.3, 8.1_

- [x] 14. Implement Stage 1 pickup count
  - [x] 14.1 Implement Stage 1 pickup service, CountEntry source-of-truth, and lot creation
    - Create `apps/api/src/modules/counts/stage1-pickup.service.ts` + `count-entries.service.ts` (+ `counts.module`, `counts.controller`): `POST /lots/stage1`
    - Persist counts as normalized `CountEntry` rows (source of truth) and roll up `LotItem.stageNCount`; require client signature; capture GPS lat/lng + UTC timestamp; per-item count input per configured column (per-bag for Hostel/PG with active bags); validate integer 0-9,999; create Lot `COLLECTED`; dedupe by `(tenantId, idempotencyKey)`
    - Define `count.schema.ts` (stage 1-4 payloads + idempotencyKey + base version)
    - _Requirements: 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 12.6_

  - [x] 14.2 Build pickup capture UI (count grid, signature, photo)
    - Create `components/count-grid` (live grand total within 1s), `components/signature-pad`, `components/photo-capture`; assemble `PickupCountFlow.tsx`
    - _Requirements: 8.2, 8.4, 8.6, 8.7_

  - [x] 14.3 Implement media module (GCS upload + signed URL)
    - Create `apps/api/src/modules/media/` (`module`, `controller`, `service`): `POST /media/upload-url` (resumable signed upload URL), `POST /media`, `GET /media/:id/url`; private bucket, time-limited signed URLs; persist `MediaFile` references
    - _Requirements: 21.1, 21.2_

  - [x]* 14.4 Write property test for grand-total equals sum of counts
    - **Property 6: Grand-total equals sum of item (and bag) counts**
    - **Validates: Requirements 8.2, 8.7**

  - [x]* 14.5 Write property test for per-item count range validation
    - **Property 7: Per-item count range validation** — accepted iff integer 0-9,999; otherwise rejected, invalid field flagged, others retained
    - **Validates: Requirements 8.8**

- [x] 15. Implement offline queues and synchronization
  - [x] 15.1 Implement IndexedDB offline storage layer with base version capture
    - Create `apps/web/src/offline/db.ts` with four stores (`countQueue`, `mediaQueue`, `drafts`, `cache`), `queue-repo.ts` (enqueue/dequeue, retry counter max 5, capture base `version` token per entry), `conflict.ts`, `stores/sync.store.ts`, `components/sync-indicator`
    - _Requirements: 16.1, 16.6, 16.7_

  - [x] 15.2 Implement Workbox background sync and ordered count-data drain
    - Create `pwa/service-worker.ts`, `pwa/sync-queue.ts`, `pwa/register-sw.ts`: drain `countQueue` in ascending UTC timestamp order, begin within 30s of reconnect
    - _Requirements: 16.2_

  - [x] 15.3 Implement separate resumable media-upload queue
    - Create `apps/web/src/offline/media-queue.ts` uploading photos/signatures directly to GCS via **resumable signed upload URLs**, independent of the count-data queue so a failed/large media upload never blocks count sync; count entries reference media by id
    - _Requirements: 16.9, 21.1_

  - [x] 15.4 Implement server sync endpoint (idempotent dedupe / version-conflict / conflict / retry)
    - Create `apps/api/src/modules/sync/` (`module`, `controller`, `service`): `POST /sync` upsert by `(tenantId, idempotencyKey)`; compare captured base `version` to server `version` and return 409 `SYNC_VERSION_CONFLICT` on mismatch (retain server state, bump version on success); return 201 apply / 200 replay / 409 `SYNC_CONFLICT` / 5xx transient
    - _Requirements: 16.3, 16.4, 16.5, 16.6, 16.7, 16.8_

  - [x]* 15.5 Write property test for offline-sync idempotence
    - **Property 2: Offline-sync idempotence** — applying an entry any number of times yields exactly one record and identical final state
    - **Validates: Requirements 8.9, 16.3, 16.4**

  - [x]* 15.6 Write property test for sync queue ordering
    - **Property 26: Sync queue ordering** — entries processed in ascending recorded UTC timestamp order
    - **Validates: Requirements 16.2**

  - [x]* 15.7 Write property test for optimistic-concurrency conflict detection
    - **Property 27: Optimistic-concurrency conflict detection** — base version != server version is rejected as a conflict with server state retained; matching base version applies and increments the version token
    - **Validates: Requirements 16.7, 16.8**

  - [x]* 15.8 Write property test for bounded sync retry
    - **Property 28: Bounded sync retry** — at most 5 retries with same key then FAILED; conflict rejected with server state retained
    - **Validates: Requirements 16.5, 16.6**

- [x] 16. Implement pickup history
  - [x] 16.1 Build pickup history view
    - Create worker pickup history listing synced/pending/failed Stage 1 entries from cache + server
    - _Requirements: 8.5, 16.6_

- [x] 17. M2 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M3 — Plant (Tagger + Packer)

- [ ] 18. Implement Tagger (Stage 2 + wash pipeline)
  - [ ] 18.1 Implement Stage 2 tagging service and queue
    - Create `apps/api/src/modules/counts/stage2-tagging.service.ts`: Tagger incoming queue (`status=COLLECTED`), expected (Stage 1) vs actual entry, mandatory discrepancy classification (Missing/Extra/Unknown/Found), defect flagging requiring classification + photo; persist Stage 2 as `CountEntry` rows with `LotItem` roll-up (per-bag where applicable), re-submission chaining via `supersededById`; transition to `TAGGED` only when no discrepancy, else hold `COLLECTED` + block
    - Create `TaggingQueue.tsx`, `TaggingCountFlow.tsx`; define `discrepancy.schema.ts`
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 12.6_

  - [ ] 18.2 Implement wash pipeline transitions Kanban (WASHED/DRYING/IRONED)
    - Add ops transitions in lots controller/service + Kanban board UI for WASHED -> DRYING -> IRONED
    - _Requirements: 13.1_

  - [ ]* 18.3 Write property test for stage-order enforcement
    - **Property 10: Stage-order enforcement** — submission for a stage whose predecessor is incomplete is rejected, nothing persisted, prior stage named
    - **Validates: Requirements 12.1, 12.2**

  - [ ]* 18.4 Write property test for discrepancy block until acknowledgement
    - **Property 11: Discrepancy block until acknowledgement** — next-stage rejected until Admin acknowledges
    - **Validates: Requirements 12.3, 12.4, 12.5**

- [ ] 19. Implement Packer (Stage 3 + reconciliation + packing slip)
  - [ ] 19.1 Implement Packer queue with hotel fast-track ordering
    - `GET /lots?status=IRONED` ordered Hotel-first then others, each by earliest `stage1At`; create `PackerQueue.tsx`
    - _Requirements: 10.1_

  - [ ] 19.2 Implement Stage 3 packing, three-way reconciliation, attribution, auto-investigation
    - Create `apps/api/src/modules/counts/stage3-packing.service.ts` + `modules/reconciliation/reconciliation.service.ts`: side-by-side S1/S2/S3, net shortfall `max(s1-s3,0)`, interval attribution `max(s1-s2,0)` / `max(s2-s3,0)`, per-bag shortfall; read `Shortfall_Threshold` from `Setting` (per-client override -> tenant default); emit `ShortfallDetected` domain event that drives creation of exactly one Investigation when lot net shortfall exceeds the threshold; require reason + note(<=500) + photo on missing/damaged; transition to `PACKED`
    - Create `PackingCountFlow.tsx`
    - _Requirements: 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9_

  - [ ] 19.3 Implement packing slip generate/parse round-trip
    - Create `apps/api/src/modules/counts/packing-slip.service.ts` + `packing-slip.schema.ts`: `GET /lots/:id/packing-slip` including every LotItem + Stage 3 quantity; provide parser inverse of generator
    - _Requirements: 10A.1, 10A.2_

  - [ ] 19.4 Implement discrepancy block and Admin acknowledge
    - `POST /lots/:id/ack-discrepancy` clears `blocked`; raise Admin_Alert (via outbox) within 5s on discrepancy recording; reject next stage while blocked
    - _Requirements: 12.3, 12.4, 12.5_

  - [ ]* 19.5 Write property test for net shortfall and stage-interval attribution
    - **Property 8: Net shortfall and stage-interval attribution**
    - **Validates: Requirements 10.3, 10.4**

  - [ ]* 19.6 Write property test for threshold-triggered single investigation
    - **Property 9: Threshold-triggered single investigation** — exactly one Investigation iff net shortfall exceeds the configured Shortfall_Threshold
    - **Validates: Requirements 10.6**

  - [ ]* 19.7 Write property test for packing-slip round-trip
    - **Property 3: Packing-slip round-trip** — parse(generate(lot)) equals source Stage 3 quantities, all items present
    - **Validates: Requirements 10A.1, 10A.2**

- [ ] 20. M3 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M4 — Stage 4 + Investigations

- [ ] 21. Implement Stage 4 delivery and lot lifecycle
  - [ ] 21.1 Implement Stage 4 delivery count service
    - Create `apps/api/src/modules/counts/stage4-delivery.service.ts`: pre-fill read-only Stage 3 reference, require GPS + client signature, classify each shortfall item Missing/Deferred; persist as `CountEntry` rows with roll-up; create `DeliveryCountFlow.tsx`
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

  - [ ] 21.2 Implement delivery lifecycle and pending-items tracker
    - DELIVERED when all match; DELIVERED-with-pending when Missing/Deferred; create/resolve `PendingItem`; COMPLETED only when all resolved
    - _Requirements: 11.5, 11.6, 11.7, 13.5_

  - [ ] 21.3 Implement lot lifecycle state machine and transitions
    - Create `apps/api/src/modules/lots/lot-lifecycle.machine.ts` + `lots.service.ts`/`lots.controller.ts`: `POST /lots/:id/transition`; forward by exactly one; Admin-only backward override with 10-500 char reason logged to audit; append `LotStatusHistory` (from, to, user, UTC) on every accepted transition
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.6_

  - [ ]* 21.4 Write property test for delivery-pending lifecycle
    - **Property 14: Delivery-pending lifecycle**
    - **Validates: Requirements 11.4, 11.6, 11.7, 13.5**

  - [ ]* 21.5 Write property test for forward lot transition by exactly one status
    - **Property 12: Forward lot transition by exactly one status**
    - **Validates: Requirements 13.1, 13.2**

  - [ ]* 21.6 Write property test for status history append on transition
    - **Property 13: Status history append on transition**
    - **Validates: Requirements 13.6**

- [ ] 22. Implement Investigations and Complaints
  - [ ] 22.1 Implement investigations case lifecycle
    - Create `apps/api/src/modules/investigations/` (`module`, `controller`, `service`, `investigation.machine.ts`): `POST /investigations`, `PATCH /investigations/:id/status`; record lot/client/item/shortfall(>=1)/origin stage/responsible worker; legal transitions only (Open->Investigating, Investigating->Recovered|Compensation, Recovered|Compensation->Closed); append `InvestigationEvent` (from,to,admin,note<=1000,UTC); Admin-only
    - Define `investigation.schema.ts`; build `InvestigationsPage.tsx`
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

  - [ ] 22.2 Implement complaints management
    - Create `apps/api/src/modules/complaints/` (`module`, `controller`, `service`): `POST /complaints`, `PATCH /complaints/:id/status`; type enum + status Open/In Progress/Resolved with acting admin + UTC timestamp
    - Define `complaint.schema.ts`; build `ComplaintsPage.tsx`
    - _Requirements: 15.1, 15.2, 15.3_

  - [ ]* 22.3 Write property test for investigation transition legality
    - **Property 15: Investigation transition legality**
    - **Validates: Requirements 14.2, 14.4, 14.5**

  - [ ]* 22.4 Write unit tests for complaint type/status constraints
    - Valid type enum; status transitions persisted with admin + timestamp
    - _Requirements: 15.1, 15.2, 15.3_

- [ ] 23. M4 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M6 — Dashboard + Analytics

- [ ] 24. Implement operational dashboard
  - [ ] 24.1 Implement dashboard service and page
    - Create `apps/api/src/modules/dashboard/` (`module`, `controller`, `service`): `GET /dashboard` KPI cards (Active Clients, Today Pickups, Today Deliveries, Orders In Progress, Outstanding Dues, Missing Items This Month) + today schedule + alert strip
    - Build `DashboardPage.tsx` with TanStack Query background refetch for auto-refresh
    - _Requirements: 17.1, 17.2, 17.3, 17.4_

  - [ ] 24.2 Implement Laundry Pulse live ticker
    - Add live activity ticker component fed by recent operational events on the dashboard
    - _Requirements: 17.3, 17.4_

  - [ ]* 24.3 Write unit tests for KPI computations
    - Verify each KPI math against fixture data
    - _Requirements: 17.1_

- [ ] 25. Implement analytics and reporting
  - [ ] 25.1 Implement incremental scheduled daily rollup job
    - Create `apps/api/src/modules/analytics/rollup.processor.ts` (registered as a **repeatable** BullMQ job via `jobs/scheduler.ts`) + `analytics.service.ts`: process only the delta since the last watermark, implemented with hand-written raw SQL via Prisma `$queryRaw`, writing `AnalyticsDailyRollup` (clothesWashed, missingItems, discrepancies, avgTatSeconds, metrics)
    - _Requirements: 18.2, 25.4_

  - [ ] 25.2 Implement report endpoints and charts
    - Create `analytics.controller.ts` `GET /reports/:type` for clothes washed, missing, discrepancies, worker performance, client growth, workload heatmap, TAT; build `ReportsPage.tsx` with Recharts (`components/charts`)
    - _Requirements: 18.1_

  - [ ] 25.3 Implement CSV/PDF export
    - Create `export.service.ts` + `GET /reports/:type/export?fmt=csv|pdf`
    - _Requirements: 18.3_

  - [ ]* 25.4 Write unit tests for CSV export row content
    - Verify export rows match report data for a sample report
    - _Requirements: 18.3_

- [ ] 26. M6 Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

### M7 — Hardening + Launch

- [ ] 27. Implement immutable audit logging
  - [ ] 27.1 Implement append-only audit log, DB trigger, interceptor, and UI
    - Create `apps/api/src/modules/audit/` (`module`, `controller`, `service`) + `interceptors/audit.interceptor.ts`: append on auth, permission-denied, lot backward override, data modification (user, action, entity, UTC)
    - Add `BEFORE UPDATE OR DELETE` trigger on `AuditLog` + revoke UPDATE/DELETE privileges; `GET /audit` read-only; build `AuditLogPage.tsx`
    - _Requirements: 20.1, 20.2_

  - [ ]* 27.2 Write property test for append-only audit on auditable actions
    - **Property 23: Append-only audit on auditable actions** — record appended for each auditable action; modify/delete denied
    - **Validates: Requirements 20.1, 20.2**

- [ ] 28. Implement rate limiting and media hardening
  - [ ] 28.1 Implement Redis token-bucket rate limiting guard
    - Create `apps/api/src/guards/rate-limit.guard.ts`: per-client-identifier token bucket; 429 `RATE_LIMITED` on exhaustion; wire globally
    - _Requirements: 22.1_

  - [ ] 28.2 Harden GCS signed-URL media flow
    - In `media.service.ts` enforce a content-type allowlist + max-size validation (from `Setting` `MEDIA_MAX_BYTES`) on upload, bounded signed-URL TTLs for both upload and read URLs (from `Setting` `SIGNED_URL_TTL_SECONDS`), and reject access through expired signed URLs; authorization check before issuing any URL
    - _Requirements: 21.1, 21.2, 21.3, 21.4_

- [ ] 29. Implement internal notifications via outbox + queue
  - [ ] 29.1 Implement notifications module (WhatsApp->SMS->web push, internal-only)
    - Create `apps/api/src/modules/notifications/` (`module`, `service`, `channels/whatsapp.channel.ts`, `sms.channel.ts`, `webpush.channel.ts`) and wire `jobs/notification.processor.ts`: recipients Admin/Worker only (never Client); delivery flows through the transactional outbox + BullMQ pipeline (WhatsApp-first, SMS fallback, web push where subscribed) with durable retries; persist `Notification` with channel/result/deliveredVia
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 25.2_

  - [ ]* 29.2 Write property test for notifications never reach clients
    - **Property 24: Notifications never reach clients** — resolved recipient set contains only Admin/Worker, never Client
    - **Validates: Requirements 19.1, 19.2**

- [ ] 30. Implement security review, resilience, localization, and launch hardening
  - [ ] 30.1 Perform security-hardening review and fixes
    - Verify and close gaps for httpOnly/Secure/SameSite refresh cookie + CSRF, refresh rotation/reuse-detection, per-IP OTP throttle, parameterized `set_config` (no `$executeRawUnsafe`), and the append-only `AuditLog` trigger; add focused regression tests where gaps are found
    - _Requirements: 1.11, 1.12, 1.13, 1.14, 3.2, 20.2_

  - [ ] 30.2 Implement backup/restore drill referencing Cloud SQL PITR
    - Add `infra/gcp/restore-runbook.md` plus a smoke test verifying the Cloud SQL managed daily backup + point-in-time recovery settings are present/enabled in `infra/gcp/cloud-sql.tf`
    - _Requirements: 22.2, 22.3_

  - [ ] 30.3 Implement dark mode and Asia/Kolkata/INR localization polish
    - Wire `theme.store.ts` dark mode; render all timestamps Asia/Kolkata from UTC; format INR from paise across UI using `@bls/shared` helpers
    - _Requirements: 24.1, 24.3, 24.4_

  - [ ]* 30.4 Write property test for localization round-trips
    - **Property 29: Localization round-trips** — UTC<->Asia/Kolkata instant preserved; paise->INR->paise preserved
    - **Validates: Requirements 24.1, 24.2, 24.3**

  - [ ]* 30.5 Write load-testing scripts and observability configuration
    - Add k6 (or equivalent) load-test scripts for auth + count submission + sync paths; add structured logging/metrics/tracing config and security headers verification smoke test
    - _Requirements: 22.1, 22.2_

- [ ] 31. M7 Final Checkpoint
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test tasks and can be skipped for a faster MVP; core implementation tasks must always be implemented.
- Each task references specific requirement sub-clauses for traceability.
- All 29 design correctness properties are covered exactly once by a dedicated `fast-check` property test. The three prioritized properties (Property 1 cross-client + cross-tenant non-leakage, Property 2 offline-sync idempotence, Property 3 packing-slip round-trip) are placed near their implementation. The newly added properties are Property 22 (refresh rotation & reuse detection, M0), Property 25 (outbox at-least-once delivery, M0), and Property 27 (optimistic-concurrency conflict, M2).
- Property tests are placed close to the implementation they validate to catch regressions early; shared arbitraries live in `apps/api/test/pbt/generators.ts`.
- Checkpoints provide milestone boundaries aligned with the user's milestone-by-milestone execution order.
- M5 Billing is intentionally excluded from this build (Requirement 23).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "1.5", "1.6"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2", "2.3", "3.1", "3.3"] },
    { "id": 4, "tasks": ["2.4", "2.5", "2.6", "3.2", "4.1", "4.2"] },
    { "id": 5, "tasks": ["3.4", "4.3", "5.1", "5.2"] },
    { "id": 6, "tasks": ["4.4", "4.5", "4.6", "4.7", "5.3", "7.1"] },
    { "id": 7, "tasks": ["7.2", "8.1"] },
    { "id": 8, "tasks": ["8.2", "8.3", "8.4", "8.5", "9.1"] },
    { "id": 9, "tasks": ["8.6", "9.2", "10.1", "11.1", "11.2"] },
    { "id": 10, "tasks": ["10.2", "10.3", "10.4", "13.1"] },
    { "id": 11, "tasks": ["13.2", "14.1", "14.3"] },
    { "id": 12, "tasks": ["14.2", "15.1"] },
    { "id": 13, "tasks": ["14.4", "14.5", "15.2", "15.3", "15.4"] },
    { "id": 14, "tasks": ["15.5", "15.6", "15.7", "15.8", "16.1"] },
    { "id": 15, "tasks": ["18.1", "18.2"] },
    { "id": 16, "tasks": ["18.3", "18.4", "19.1"] },
    { "id": 17, "tasks": ["19.2", "19.3"] },
    { "id": 18, "tasks": ["19.4", "19.5", "19.6", "19.7"] },
    { "id": 19, "tasks": ["21.1", "21.3"] },
    { "id": 20, "tasks": ["21.2"] },
    { "id": 21, "tasks": ["21.4", "21.5", "21.6", "22.1", "22.2"] },
    { "id": 22, "tasks": ["22.3", "22.4", "24.1"] },
    { "id": 23, "tasks": ["24.2", "24.3", "25.1"] },
    { "id": 24, "tasks": ["25.2", "25.3"] },
    { "id": 25, "tasks": ["25.4", "27.1"] },
    { "id": 26, "tasks": ["27.2", "28.1", "28.2", "29.1"] },
    { "id": 27, "tasks": ["29.2", "30.1", "30.2", "30.3"] },
    { "id": 28, "tasks": ["30.4", "30.5"] }
  ]
}
```
