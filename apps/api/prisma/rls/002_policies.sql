-- apps/api/prisma/rls/002_policies.sql
--
-- Role-aware Row-Level Security policies (Requirements 3.2-3.9).
--
-- Session GUCs (set transaction-local by ContextService.runInContext via
-- parameterized set_config):
--   app.tenant_id     -- the Operator Tenant uuid (always required)
--   app.role          -- ADMIN | DELIVERY_BOY | TAGGER | PACKER
--   app.client_scope  -- CSV of authorized client uuids (Workers); '' for Admin
--
-- Two policy shapes:
--   * Client-owned tables  -> Admin policy (tenant-only) + Worker policy
--                             (tenant AND client scope). Admin can aggregate
--                             across every client of the tenant; a Worker can
--                             only ever see/modify rows of its assigned clients.
--   * Tenant-only tables    -> a single tenant predicate for all roles
--                             (AuditLog, Outbox, AnalyticsDailyRollup, plus
--                             non-client-scoped catalog/system tables).
--
-- If app.tenant_id is unset, current_setting() raises and the transaction fails
-- closed -> the API maps this to an authorization error with zero rows (Req 3.7).
--
-- NULLIF(current_setting('app.client_scope'), '') guards the uuid[] cast so that
-- an empty client scope (e.g. an Admin request) never errors: NULLIF -> NULL ->
-- string_to_array(NULL) -> NULL, and `= ANY(NULL)` yields NULL (row excluded by
-- the Worker policy, while the Admin policy admits the row).
--
-- Idempotent: every policy is dropped (IF EXISTS) before being (re)created.

-- ── Client-owned tables: role-aware (tenant + client) ────────────────────────

-- Client
DROP POLICY IF EXISTS client_admin ON "Client";
CREATE POLICY client_admin ON "Client"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS client_worker ON "Client";
CREATE POLICY client_worker ON "Client"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- ClientSchedule
DROP POLICY IF EXISTS clientschedule_admin ON "ClientSchedule";
CREATE POLICY clientschedule_admin ON "ClientSchedule"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS clientschedule_worker ON "ClientSchedule";
CREATE POLICY clientschedule_worker ON "ClientSchedule"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- ClientItemColumn
DROP POLICY IF EXISTS clientitemcolumn_admin ON "ClientItemColumn";
CREATE POLICY clientitemcolumn_admin ON "ClientItemColumn"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS clientitemcolumn_worker ON "ClientItemColumn";
CREATE POLICY clientitemcolumn_worker ON "ClientItemColumn"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- ClientBag
DROP POLICY IF EXISTS clientbag_admin ON "ClientBag";
CREATE POLICY clientbag_admin ON "ClientBag"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS clientbag_worker ON "ClientBag";
CREATE POLICY clientbag_worker ON "ClientBag"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Lot
DROP POLICY IF EXISTS lot_admin ON "Lot";
CREATE POLICY lot_admin ON "Lot"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS lot_worker ON "Lot";
CREATE POLICY lot_worker ON "Lot"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- LotItem
DROP POLICY IF EXISTS lotitem_admin ON "LotItem";
CREATE POLICY lotitem_admin ON "LotItem"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS lotitem_worker ON "LotItem";
CREATE POLICY lotitem_worker ON "LotItem"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- CountEntry
DROP POLICY IF EXISTS countentry_admin ON "CountEntry";
CREATE POLICY countentry_admin ON "CountEntry"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS countentry_worker ON "CountEntry";
CREATE POLICY countentry_worker ON "CountEntry"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- LotStatusHistory
DROP POLICY IF EXISTS lotstatushistory_admin ON "LotStatusHistory";
CREATE POLICY lotstatushistory_admin ON "LotStatusHistory"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS lotstatushistory_worker ON "LotStatusHistory";
CREATE POLICY lotstatushistory_worker ON "LotStatusHistory"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Signature
DROP POLICY IF EXISTS signature_admin ON "Signature";
CREATE POLICY signature_admin ON "Signature"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS signature_worker ON "Signature";
CREATE POLICY signature_worker ON "Signature"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- MediaFile
DROP POLICY IF EXISTS mediafile_admin ON "MediaFile";
CREATE POLICY mediafile_admin ON "MediaFile"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS mediafile_worker ON "MediaFile";
CREATE POLICY mediafile_worker ON "MediaFile"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Discrepancy
DROP POLICY IF EXISTS discrepancy_admin ON "Discrepancy";
CREATE POLICY discrepancy_admin ON "Discrepancy"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS discrepancy_worker ON "Discrepancy";
CREATE POLICY discrepancy_worker ON "Discrepancy"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Defect
DROP POLICY IF EXISTS defect_admin ON "Defect";
CREATE POLICY defect_admin ON "Defect"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS defect_worker ON "Defect";
CREATE POLICY defect_worker ON "Defect"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- PendingItem
DROP POLICY IF EXISTS pendingitem_admin ON "PendingItem";
CREATE POLICY pendingitem_admin ON "PendingItem"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS pendingitem_worker ON "PendingItem";
CREATE POLICY pendingitem_worker ON "PendingItem"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Investigation
DROP POLICY IF EXISTS investigation_admin ON "Investigation";
CREATE POLICY investigation_admin ON "Investigation"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS investigation_worker ON "Investigation";
CREATE POLICY investigation_worker ON "Investigation"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- InvestigationEvent
DROP POLICY IF EXISTS investigationevent_admin ON "InvestigationEvent";
CREATE POLICY investigationevent_admin ON "InvestigationEvent"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS investigationevent_worker ON "InvestigationEvent";
CREATE POLICY investigationevent_worker ON "InvestigationEvent"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- RateCard
DROP POLICY IF EXISTS ratecard_admin ON "RateCard";
CREATE POLICY ratecard_admin ON "RateCard"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS ratecard_worker ON "RateCard";
CREATE POLICY ratecard_worker ON "RateCard"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- Complaint
DROP POLICY IF EXISTS complaint_admin ON "Complaint";
CREATE POLICY complaint_admin ON "Complaint"
  USING      (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK (current_setting('app.role') = 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS complaint_worker ON "Complaint";
CREATE POLICY complaint_worker ON "Complaint"
  USING      (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]))
  WITH CHECK (current_setting('app.role') <> 'ADMIN' AND "tenantId" = current_setting('app.tenant_id')::uuid
              AND "clientId" = ANY (string_to_array(NULLIF(current_setting('app.client_scope'), ''), ',')::uuid[]));

-- ── Tenant-scoped tables: single tenant predicate (all roles) ────────────────
-- Non-client-scoped catalog/identity/system tables and the explicitly tenant-only
-- system tables (AuditLog, Outbox, AnalyticsDailyRollup) carry ONLY the tenant
-- predicate. Per-role access to these is governed by RBAC at the route/service
-- layers; RLS here guarantees operator-tenant isolation (Req 3.2, 3.4, 3.9).

DROP POLICY IF EXISTS user_tenant ON "User";
CREATE POLICY user_tenant ON "User"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS itemtypecatalog_tenant ON "ItemTypeCatalog";
CREATE POLICY itemtypecatalog_tenant ON "ItemTypeCatalog"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS machine_tenant ON "Machine";
CREATE POLICY machine_tenant ON "Machine"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS notification_tenant ON "Notification";
CREATE POLICY notification_tenant ON "Notification"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS setting_tenant ON "Setting";
CREATE POLICY setting_tenant ON "Setting"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

-- Holiday is tenant-scoped (not client-owned): a holiday excludes a date from
-- schedule generation for ALL clients of the operator tenant (Req 5.4), so it
-- carries only the tenant predicate. Admins manage it; RLS guarantees
-- operator-tenant isolation (Req 3.2, 3.4).
DROP POLICY IF EXISTS holiday_tenant ON "Holiday";
CREATE POLICY holiday_tenant ON "Holiday"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS auditlog_tenant ON "AuditLog";
CREATE POLICY auditlog_tenant ON "AuditLog"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS outbox_tenant ON "Outbox";
CREATE POLICY outbox_tenant ON "Outbox"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);

DROP POLICY IF EXISTS analyticsdailyrollup_tenant ON "AnalyticsDailyRollup";
CREATE POLICY analyticsdailyrollup_tenant ON "AnalyticsDailyRollup"
  USING      ("tenantId" = current_setting('app.tenant_id')::uuid)
  WITH CHECK ("tenantId" = current_setting('app.tenant_id')::uuid);
