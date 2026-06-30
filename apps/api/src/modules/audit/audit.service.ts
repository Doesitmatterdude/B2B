import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  auditLogPageSchema,
  auditLogSchema,
  type AuditAction,
  type AuditLogEntry,
  type AuditLogPage,
  type AuditQuery,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService, type RequestContext } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { TenancyService } from '../tenancy/tenancy.service';

/** A single appendable audit entry (Req 20.1). */
export interface AuditEntryInput {
  /** Acting user id; null for system/auth events with no resolved principal. */
  actingUserId?: string | null;
  /** The auditable action category. */
  action: AuditAction;
  /** The affected entity (e.g. `Lot`, controller name, or route). */
  entity: string;
  /** The affected record id, when a single record is identifiable (UUID). */
  entityId?: string | null;
  /** Free-form structured detail for the event. */
  metadata?: Record<string, unknown> | null;
  /**
   * Operator Tenant id. REQUIRED only when appending within an existing Prisma
   * transaction (the `tx` target form); ignored for the `RequestContext` form,
   * where the tenant is taken from the context.
   */
  tenantId?: string;
}

/** Either an in-flight Prisma transaction, or a request context to open one. */
type AuditTarget = Prisma.TransactionClient | RequestContext;

/** Columns returned for an audit row read by the Admin endpoint. */
const AUDIT_SELECT = {
  id: true,
  actingUserId: true,
  action: true,
  entity: true,
  entityId: true,
  metadata: true,
  createdAt: true,
} satisfies Prisma.AuditLogSelect;

/** True when the append target is a Prisma transaction client (vs a context). */
function isTransactionClient(target: AuditTarget): target is Prisma.TransactionClient {
  return (
    typeof (target as { auditLog?: { create?: unknown } }).auditLog?.create ===
    'function'
  );
}

/**
 * Immutable audit-logging service (Requirement 20).
 *
 * {@link append} writes a single Audit_Log row capturing the acting user, the
 * action, the affected record, and a UTC timestamp (Req 20.1). It accepts either
 *  - an existing Prisma transaction (so domain modules can append atomically in
 *    the same transaction as the change they describe — e.g. the Lot backward
 *    override), in which case `entry.tenantId` must be supplied; or
 *  - a {@link RequestContext}, in which case it opens its own RLS-scoped
 *    transaction via {@link ContextService.runInContext} and takes the tenant
 *    from the context.
 *
 * The Audit_Log is append-only (Req 20.2): there is no update/delete path here,
 * and the database enforces immutability with a BEFORE UPDATE OR DELETE trigger
 * plus revoked UPDATE/DELETE privileges (`prisma/rls/003_audit_append_only.sql`).
 *
 * {@link list} is the Admin-only, read-only query surface (Req 20.1) backing
 * `GET /audit`, with filter + pagination.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
  ) {}

  /**
   * Append an immutable Audit_Log record (Req 20.1). When `target` is a Prisma
   * transaction the row is written in that transaction (atomic with the audited
   * change) and `entry.tenantId` is required; when `target` is a
   * {@link RequestContext} a fresh RLS-scoped transaction is opened.
   */
  async append(target: AuditTarget, entry: AuditEntryInput): Promise<void> {
    if (isTransactionClient(target)) {
      const tenantId = entry.tenantId;
      if (!tenantId) {
        throw new Error(
          'AuditService.append requires entry.tenantId when writing within a transaction.',
        );
      }
      await this.write(target, tenantId, entry);
      return;
    }

    const ctx = target;
    await this.context.runInContext(ctx, (tx) =>
      this.write(tx, ctx.tenantId, entry),
    );
  }

  /**
   * Admin-only read of the Audit_Log (Req 20.1) with optional filters on action,
   * entity, and acting user, ordered newest-first and paginated. Postgres RLS
   * scopes the read to the Operator Tenant; the explicit role check rejects any
   * non-Admin caller with `FORBIDDEN_ROLE` before a query is attempted.
   */
  async list(
    principal: AuthPrincipal | undefined,
    query: AuditQuery,
  ): Promise<AuditLogPage> {
    const ctx = this.tenancy.resolveContext(principal);
    if (ctx.role !== 'ADMIN') {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: 'Only an Admin may read the audit log.',
      });
    }

    const where: Prisma.AuditLogWhereInput = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.entity ? { entity: query.entity } : {}),
      ...(query.actingUserId ? { actingUserId: query.actingUserId } : {}),
    };

    return this.context.runInContext(ctx, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: AUDIT_SELECT,
        }),
        tx.auditLog.count({ where }),
      ]);

      return auditLogPageSchema.parse({
        items: rows.map((row) => this.toEntry(row)),
        page: query.page,
        pageSize: query.pageSize,
        total,
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Insert the append-only row (Req 20.1). `createdAt` defaults to now() (UTC). */
  private async write(
    tx: Prisma.TransactionClient,
    tenantId: string,
    entry: AuditEntryInput,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        tenantId,
        actingUserId: entry.actingUserId ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ?? null,
        metadata:
          entry.metadata === undefined || entry.metadata === null
            ? Prisma.JsonNull
            : (entry.metadata as Prisma.InputJsonValue),
      },
    });
  }

  /** Map a persisted Audit_Log row to the validated wire shape. */
  private toEntry(row: {
    id: string;
    actingUserId: string | null;
    action: string;
    entity: string;
    entityId: string | null;
    metadata: Prisma.JsonValue | null;
    createdAt: Date;
  }): AuditLogEntry {
    const metadata =
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : null;
    return auditLogSchema.parse({
      id: row.id,
      actingUserId: row.actingUserId ?? null,
      action: row.action,
      entity: row.entity,
      entityId: row.entityId ?? null,
      metadata,
      createdAt: row.createdAt.toISOString(),
    });
  }
}
