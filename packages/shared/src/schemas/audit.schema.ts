import { z } from 'zod';
import { AuditAction } from '../enums';
import { pagination, uuid } from './common';

/**
 * Audit log schemas (Requirement 20). Shared by the API (read endpoint response
 * validation) and the web Admin portal (list rendering + filters), so the
 * append-only Audit_Log wire shape has a single source of truth.
 *
 * The Audit_Log is append-only (Req 20.2): there is intentionally NO update or
 * delete schema — the only mutation is the server-side append, and any attempt
 * to modify or delete an existing record is denied at the database (trigger +
 * revoked privileges).
 */

/**
 * A persisted Audit_Log record as surfaced to the Admin read endpoint (Req
 * 20.1). Every record captures the acting user (nullable for system/auth events
 * with no resolved principal), the action category, the affected entity and its
 * optional id, free-form metadata, and the UTC timestamp of the event.
 */
export const auditLogSchema = z.object({
  id: uuid,
  actingUserId: uuid.nullable(),
  action: AuditAction,
  entity: z.string(),
  entityId: uuid.nullable(),
  metadata: z.record(z.unknown()).nullable(),
  createdAt: z.string().datetime(),
});
export type AuditLogEntry = z.infer<typeof auditLogSchema>;

/**
 * Query parameters for the Admin-only audit read endpoint (Req 20.1). Extends
 * the standard pagination with optional filters on action category, affected
 * entity, and acting user.
 */
export const auditQuerySchema = pagination.extend({
  action: AuditAction.optional(),
  entity: z.string().min(1).max(100).optional(),
  actingUserId: uuid.optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** A page of audit records plus the pagination envelope (Req 20.1). */
export const auditLogPageSchema = z.object({
  items: z.array(auditLogSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
});
export type AuditLogPage = z.infer<typeof auditLogPageSchema>;
