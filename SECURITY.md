# Security Posture — Bucato Laundry Service (BLS)

This document summarizes the security controls implemented in BLS and maps each
to the requirement(s) it satisfies. It is the output of the Task 30.1
security-hardening review. Every control below was verified during the review;
focused regression tests (see the bottom of this document) lock the invariants
in place so they cannot silently regress.

## Authentication & Session Security

| Control | Implementation | Requirement |
| --- | --- | --- |
| Admin password storage | Argon2id hashing; verification never leaks unknown-email vs bad-password (generic `AUTH_INVALID`) | 1.7 |
| Access token storage | Short-lived JWT (15m) returned in the response body, held **in memory only** on the client | 1.1, 1.13 |
| Refresh token storage | Delivered exclusively in an **httpOnly + Secure + SameSite=strict** cookie (`bls_refresh_token`); never in a JSON body or local storage | 1.13 |
| CSRF protection | Double-submit cookie scheme: a readable `bls_csrf_token` cookie must be echoed in the `x-csrf-token` header on cookie-authenticated mutating endpoints (`/auth/refresh`, `/auth/logout`); enforced by `CsrfGuard` | 1.13 |
| Refresh-token rotation | Each successful refresh is one-time-use: issues a new refresh token and invalidates the presented one (Token Family index in Redis) | 1.5, 1.11 |
| Reuse detection | Presenting a rotated-out (already-used) refresh token is treated as theft — the request is rejected (`REFRESH_REUSE_DETECTED`) and the **entire Token Family is revoked** | 1.12 |
| Logout | Revokes the whole Token Family so no descendant refresh token can issue access tokens | 1.10 |

## OTP (Worker passwordless login)

| Control | Implementation | Requirement |
| --- | --- | --- |
| OTP format & TTL | 6-digit numeric OTP, 5-minute Redis TTL | 1.2 |
| Delivery | WhatsApp-first with SMS fallback | 1.2 |
| Indistinguishable rejection | Expired vs mismatched OTP returns an identical generic error (timing-equivalent compare) | 1.4 |
| Per-phone lockout | 5 consecutive failures within 15 minutes locks the phone for 15 minutes (`AUTH_LOCKED`) | 1.9 |
| Enumeration safety | Unregistered phones do timing-equivalent work and never receive an OTP | 1.8 |
| Per-IP throttle | Per source-network-identifier rate limit on `otp/request` (`OTP_IP_THROTTLED`, 429), independent of the per-phone lockout | 1.14 |

## Authorization & Tenant/Client Isolation

| Control | Implementation | Requirement |
| --- | --- | --- |
| Three-layer RBAC | Route guard (`@Roles` + `RolesGuard`), service-layer checks, and Postgres RLS | 2.1–2.6 |
| Two-axis isolation | Role-aware Postgres RLS scoping by `tenantId` always, and by `clientId` for Worker roles; `WITH CHECK` + `FORCE ROW LEVEL SECURITY` | 3.2–3.9 |
| Parameterized session context | `runInContext` sets `app.tenant_id`, `app.role`, `app.client_scope` via **parameterized** `$queryRaw` `set_config(..., true)` (transaction-local). **No `$executeRawUnsafe` anywhere in production source** — the only occurrence is the `TRUNCATE` reset in the PBT test harness (`test/pbt/rls-db.ts`) | 3.2 |
| Fail-closed context | Missing tenant context (or a Worker without client scope) raises and maps to an authorization error returning zero records | 3.7 |
| Soft-delete | Global Prisma read middleware excludes `deletedAt IS NOT NULL` rows while retaining them in storage | 3.6 |

## Audit, Media, Rate Limiting & Resilience

| Control | Implementation | Requirement |
| --- | --- | --- |
| Append-only audit log | `AuditLog` is INSERT/SELECT only: a `BEFORE UPDATE OR DELETE` trigger raises an exception **and** UPDATE/DELETE are revoked from the application DB role (defense in depth) | 20.1, 20.2 |
| Media access control | Private GCS bucket; access only via bounded-TTL signed URLs; content-type allowlist + max-size validation on upload; expired signed URLs rejected | 21.1–21.4 |
| Rate limiting | Redis token-bucket `RateLimitGuard` per client identifier; 429 `RATE_LIMITED` on exhaustion | 22.1 |
| Backups / PITR | Cloud SQL managed automated daily backups (≥24h) + point-in-time recovery (see `infra/gcp/cloud-sql.tf` and `infra/gcp/restore-runbook.md`) | 22.2, 22.3 |
| Transport & headers | TLS at Nginx; security headers (HSTS, CSP) via helmet/nginx | — |
| Reliable async delivery | Transactional outbox written in the same DB transaction as the domain change, drained into BullMQ with durable retries surviving restart | 25.1–25.3 |

## Review Findings

No security gaps were found during the Task 30.1 review — all controls listed
above were already implemented across M0–M6 and Tasks 27–29 and verified:

- Refresh cookie attributes (`httpOnly`, `secure`, `sameSite: 'strict'`) are set
  in `auth.controller.ts`; CSRF is enforced by `CsrfGuard` on `/auth/refresh`
  and `/auth/logout`.
- Refresh rotation and reuse detection (whole-family revocation) are implemented
  in `token.service.ts`.
- The per-IP OTP throttle is implemented in `otp.service.ts`.
- The RLS context wrapper uses parameterized `set_config`; a repository-wide scan
  confirms no `$executeRawUnsafe` in production source.
- The append-only `AuditLog` trigger + privilege revocation exist in
  `prisma/rls/003_audit_append_only.sql`.

## Regression Tests

- `apps/api/src/modules/auth/csrf.guard.spec.ts` — CSRF double-submit guard
  admits matching tokens and rejects missing/mismatched tokens (Req 1.13).
- `apps/api/test/unit/security-posture.spec.ts` — source-scan asserting no
  `$executeRawUnsafe(` in `src/`, the sole occurrence is the `TRUNCATE` test
  harness, the RLS wrapper sets all three GUCs via parameterized `set_config`,
  and the append-only `AuditLog` migration installs the trigger and revokes
  UPDATE/DELETE (Req 3.2, 20.2).
- DB-backed property tests (require Postgres): `refresh-reuse.pbt-spec.ts`
  (Req 1.11, 1.12), `cross-tenant.pbt-spec.ts` (Req 3.3–3.9),
  `write-guard.pbt-spec.ts` (Req 3.8), `append-only-audit.pbt-spec.ts`
  (Req 20.1, 20.2).
