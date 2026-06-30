import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  complaintSchema,
  type Complaint,
  type ComplaintStatusChange,
  type CreateComplaint,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/** Columns returned for a Complaint row. */
const COMPLAINT_SELECT = {
  id: true,
  clientId: true,
  type: true,
  status: true,
  detail: true,
  actingAdminId: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Complaint management service (Requirement 15). The controller is a thin HTTP
 * adapter; this service holds all logic and wraps data access in
 * `ContextService.runInContext` so Postgres RLS scopes rows to the tenant.
 *
 * Enforcement layering: the route guard gates `@Roles('ADMIN')`; this service
 * re-checks the `COMPLAINT_MANAGE` capability via {@link RbacService} (Req 2.6),
 * and RLS scopes the tenant. A Complaint is logged by an Admin on behalf of a
 * Client (Req 15.1); status moves freely among Open / In Progress / Resolved
 * (Req 15.2) and every change persists the acting Admin + a UTC timestamp
 * (Req 15.3).
 */
@Injectable()
export class ComplaintsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Log a Complaint on behalf of a Client (Req 15.1). Records the Complaint type
   * (Missing Item / Damage / Delay / Wrong Count / Quality / Other — validated by
   * the schema enum), associates it with the Client, persists the optional detail
   * and the acting Admin, and starts it in the Open status.
   */
  async create(
    principal: AuthPrincipal | undefined,
    input: CreateComplaint,
  ): Promise<Complaint> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'COMPLAINT_MANAGE');
    const actingAdminId = (principal as AuthPrincipal).userId;

    const row = await this.context.runInContext(ctx, (tx) =>
      tx.complaint.create({
        data: {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          clientId: input.clientId,
          type: input.type,
          status: 'OPEN',
          detail: input.detail ?? null,
          actingAdminId,
        },
        select: COMPLAINT_SELECT,
      }),
    );
    return this.toComplaint(row);
  }

  /** List complaints for the tenant, newest first (Admin portal — Req 15). */
  async list(principal: AuthPrincipal | undefined): Promise<Complaint[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'COMPLAINT_MANAGE');

    const rows = await this.context.runInContext(ctx, (tx) =>
      tx.complaint.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: COMPLAINT_SELECT,
      }),
    );
    return rows.map((row) => this.toComplaint(row));
  }

  /**
   * Change a Complaint's status (Req 15.2, 15.3). Persists the new status (one of
   * Open / In Progress / Resolved, validated by the schema enum) together with
   * the acting Admin id and a fresh UTC `updatedAt` timestamp.
   */
  async changeStatus(
    principal: AuthPrincipal | undefined,
    id: string,
    input: ComplaintStatusChange,
  ): Promise<Complaint> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'COMPLAINT_MANAGE');
    const actingAdminId = (principal as AuthPrincipal).userId;

    return this.context.runInContext(ctx, async (tx) => {
      const existing = await tx.complaint.findUnique({
        where: { id },
        select: { id: true, deletedAt: true },
      });
      if (!existing || existing.deletedAt) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target complaint does not exist in the authorized scope.',
        });
      }

      const row = await tx.complaint.update({
        where: { id: existing.id },
        // `updatedAt` is bumped automatically (@updatedAt) → the UTC timestamp.
        data: { status: input.status, actingAdminId },
        select: COMPLAINT_SELECT,
      });
      return this.toComplaint(row);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Map a persisted Complaint row to the validated wire shape. */
  private toComplaint(row: {
    id: string;
    clientId: string;
    type: string;
    status: string;
    detail: string | null;
    actingAdminId: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): Complaint {
    return complaintSchema.parse({
      id: row.id,
      clientId: row.clientId,
      type: row.type,
      status: row.status,
      detail: row.detail ?? null,
      actingAdminId: row.actingAdminId ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
}
