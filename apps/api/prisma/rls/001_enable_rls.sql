-- apps/api/prisma/rls/001_enable_rls.sql
--
-- Enable AND force Row-Level Security on EVERY table (Requirement 3.2).
--
-- ENABLE ROW LEVEL SECURITY turns policies on; FORCE ROW LEVEL SECURITY makes the
-- policies apply even to the table owner / the application DB role, so isolation
-- cannot be bypassed by the connection the API uses. Superusers still bypass RLS,
-- so the application and test connections MUST use a non-superuser role.
--
-- Idempotent: ENABLE/FORCE are safe to re-run.

ALTER TABLE "User"                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User"                 FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Client"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Client"               FORCE  ROW LEVEL SECURITY;
ALTER TABLE "ClientSchedule"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientSchedule"       FORCE  ROW LEVEL SECURITY;
ALTER TABLE "ClientItemColumn"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientItemColumn"     FORCE  ROW LEVEL SECURITY;
ALTER TABLE "ItemTypeCatalog"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ItemTypeCatalog"      FORCE  ROW LEVEL SECURITY;
ALTER TABLE "ClientBag"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClientBag"            FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Lot"                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Lot"                  FORCE  ROW LEVEL SECURITY;
ALTER TABLE "LotItem"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LotItem"              FORCE  ROW LEVEL SECURITY;
ALTER TABLE "CountEntry"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CountEntry"           FORCE  ROW LEVEL SECURITY;
ALTER TABLE "LotStatusHistory"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LotStatusHistory"     FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Signature"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Signature"            FORCE  ROW LEVEL SECURITY;
ALTER TABLE "MediaFile"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MediaFile"            FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Discrepancy"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Discrepancy"          FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Defect"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Defect"               FORCE  ROW LEVEL SECURITY;
ALTER TABLE "PendingItem"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PendingItem"          FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Investigation"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Investigation"        FORCE  ROW LEVEL SECURITY;
ALTER TABLE "InvestigationEvent"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InvestigationEvent"   FORCE  ROW LEVEL SECURITY;
ALTER TABLE "RateCard"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RateCard"             FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Complaint"            ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Complaint"            FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Notification"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Notification"         FORCE  ROW LEVEL SECURITY;
ALTER TABLE "AuditLog"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AuditLog"             FORCE  ROW LEVEL SECURITY;
ALTER TABLE "AnalyticsDailyRollup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AnalyticsDailyRollup" FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Machine"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Machine"              FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Outbox"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Outbox"               FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Setting"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Setting"              FORCE  ROW LEVEL SECURITY;
ALTER TABLE "Holiday"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Holiday"              FORCE  ROW LEVEL SECURITY;
