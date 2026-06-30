# Cloud SQL Connector & Pooler Compatibility with Per-Request RLS Transactions

BLS enforces two-axis isolation (operator tenant + per-client scope) using
PostgreSQL Row-Level Security driven by **transaction-local** session variables
(`app.tenant_id`, `app.role`, `app.client_scope`) set via parameterized
`set_config(..., true)` at the start of every request transaction (see
`apps/api/src/prisma/context.service.ts`, task 2.3).

For this to be correct in production, the database connection path must guarantee
that **a request's transaction keeps a consistent backend connection for its whole
duration**, so the transaction-local GUCs never leak across requests on a pooled
connection.

## Connection topology

```
Cloud Run (api) ──> Cloud SQL Auth Proxy / connector ──> Cloud SQL (PostgreSQL 15)
                         (optional) PgBouncer pooler
```

- **Cloud SQL connector / Auth Proxy.** Cloud Run attaches the instance via
  `run.googleapis.com/cloudsql-instances` (see `cloud-run.api.yaml`). The connector
  provides IAM-authenticated, encrypted connectivity. It does **not** multiplex
  multiple application transactions onto one backend mid-transaction, so it is
  compatible with per-request RLS transactions.

## Pooler mode requirements

If a connection pooler (e.g. PgBouncer) is introduced for connection scaling, it
**MUST** run in **transaction** pooling mode (or **session** pooling mode), never
**statement** pooling mode:

| Pooler mode | Safe for RLS GUCs? | Why |
| --- | --- | --- |
| Session | ✅ | One client owns a backend for the whole session |
| Transaction | ✅ | One client owns a backend for the whole transaction; `set_config(..., true)` is transaction-local so it is correctly scoped |
| Statement | ❌ | Backend can change between statements — GUCs set at tx start would not apply to later statements |

Because `set_config('app.tenant_id', $1, true)` uses the **local** flag (`true`),
the setting is automatically reset at transaction end. In transaction pooling mode
each `$transaction` (Prisma interactive transaction) holds one backend for its
duration, preserving the guarantee that session variables never bleed across
requests or tenants.

## Prisma settings

- Use a bounded `connection_limit` in `DATABASE_URL` appropriate to the pooler.
- Each request calls `runInContext({tenantId, role, clientScope}, fn)`, which opens
  one interactive transaction, sets the three GUCs, then runs all queries inside
  that same transaction.

## Summary

The production data path (Cloud SQL connector, optionally fronted by a
transaction-mode pooler) is fully compatible with the per-request RLS transaction
pattern that underpins Requirement 3 isolation guarantees.
