import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  investigationDetailSchema,
  investigationSchema,
  type CreateInvestigation,
  type Investigation,
  type InvestigationDetail,
  type InvestigationStatusChange,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { TenancyService } from '../tenancy/tenancy.service';
import { assertLegalInvestigationTransition } from './investigation.machine';

/** Columns returned for an Investigation case row. */
const INVESTIGATION_SELECT = {
  id: true,
  lotId: true,
  clientId: true,
  itemTypeId: true,
  shortfallQty: true,
  originStage: true,
  responsibleUserId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Columns returned for an appended Investigation event row. */
const EVENT_SELECT = {
  id: true,
  fromStatus: true,
  toStatus: true,
  actingAdminId: true,
  note: true,
  createdAt: true,
} as const;

/**
 * Investigations case-lifecycle service (Requirement 14). The controller is a
 * thin HTTP adapter; this service holds all logic and wraps every data access in
 * `ContextService.runInContext` so Postgres role-aware RLS scopes reads/writes
 * to the tenant (+ client) axis.
 *
 * Investigations are an Admin-only management surface (Req 14.6): every method
 * rejects a non-Admin caller with `FORBIDDEN_ROLE` (403). The same
 * `Investigation` + `InvestigationEvent` model is written by the reconciliation
 * service's threshold-triggered auto-creation (M3, task 19.2), so the list/get
 * endpoints here surface both manually-created and auto-created cases uniformly.
 *
 * Status changes are validated by the pure {@link assertLegalInvestigationTransition}
 * state machine (Req 14.4, 14.5) and, on acceptance, append an immutable
 * {@link InvestigationEvent} (from, to, acting Admin, optional note ≤1000, UTC —
 * Req 14.3).
 */
@Injectable()
export class InvestigationsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
  ) {}

  /** List all Investigation cases for the tenant (Admin-only — Req 14.6). */
  async list(principal: AuthPrincipal | undefined): Promise<Investigation[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.assertAdmin(ctx.role);

    const rows = await this.context.runInContext(ctx, (tx) =>
      tx.investigation.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        select: INVESTIGATION_SELECT,
      }),
    );
    return rows.map((row) => this.toInvestigation(row));
  }

  /** Fetch a single Investigation with its ordered event log (Admin-only). */
  async get(
    principal: AuthPrincipal | undefined,
    id: string,
  ): Promise<InvestigationDetail> {
    const ctx = this.tenancy.resolveContext(principal);
    this.assertAdmin(ctx.role);

    return this.context.runInContext(ctx, async (tx) => {
      const row = await tx.investigation.findUnique({
        where: { id },
        select: {
          ...INVESTIGATION_SELECT,
          deletedAt: true,
          events: {
            orderBy: { createdAt: 'asc' },
            select: EVENT_SELECT,
          },
        },
      });
      if (!row || row.deletedAt) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target investigation does not exist in the authorized scope.',
        });
      }
      return investigationDetailSchema.parse({
        ...this.toInvestigation(row),
        events: row.events.map((event) => ({
          id: event.id,
          fromStatus: event.fromStatus,
          toStatus: event.toStatus,
          actingAdminId: event.actingAdminId,
          note: event.note ?? null,
          createdAt: event.createdAt.toISOString(),
        })),
      });
    });
  }

  /**
   * Manually open an Investigation case (Req 14.1). Records the associated Lot,
   * Client, Item_Type, shortfall quantity (≥1, enforced by the schema), origin
   * stage, optional responsible Worker, and an initial status of Open. (Threshold
   * auto-creation on shortfall is handled by the reconciliation service.)
   */
  async create(
    principal: AuthPrincipal | undefined,
    input: CreateInvestigation,
  ): Promise<Investigation> {
    const ctx = this.tenancy.resolveContext(principal);
    this.assertAdmin(ctx.role);

    const row = await this.context.runInContext(ctx, (tx) =>
      tx.investigation.create({
        data: {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          lotId: input.lotId,
          clientId: input.clientId,
          itemTypeId: input.itemTypeId,
          shortfallQty: input.shortfallQty,
          originStage: input.originStage,
          responsibleUserId: input.responsibleUserId ?? null,
          status: 'OPEN',
        },
        select: INVESTIGATION_SELECT,
      }),
    );
    return this.toInvestigation(row);
  }

  /**
   * Change an Investigation's status (Req 14.3-14.5). Admin-only (Req 14.6).
   * Validates the transition against the legal graph — an illegal transition is
   * rejected with `INVALID_TRANSITION` and the current status is retained
   * (nothing persisted). On an accepted change the status is updated and an
   * `InvestigationEvent` (from, to, acting Admin, optional note, UTC) is appended
   * atomically in the same transaction.
   */
  async changeStatus(
    principal: AuthPrincipal | undefined,
    id: string,
    input: InvestigationStatusChange,
  ): Promise<Investigation> {
    const ctx = this.tenancy.resolveContext(principal);
    this.assertAdmin(ctx.role);
    const actingAdminId = (principal as AuthPrincipal).userId;

    return this.context.runInContext(ctx, async (tx) => {
      const investigation = await tx.investigation.findUnique({
        where: { id },
        select: { id: true, clientId: true, status: true, deletedAt: true },
      });
      if (!investigation || investigation.deletedAt) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target investigation does not exist in the authorized scope.',
        });
      }

      // Req 14.4, 14.5: reject an illegal transition, retaining current status.
      assertLegalInvestigationTransition(investigation.status, input.toStatus);

      const row = await tx.investigation.update({
        where: { id: investigation.id },
        data: { status: input.toStatus },
        select: INVESTIGATION_SELECT,
      });

      // Req 14.3: append an immutable event recording the change.
      await tx.investigationEvent.create({
        data: {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          clientId: investigation.clientId,
          investigationId: investigation.id,
          fromStatus: investigation.status,
          toStatus: input.toStatus,
          actingAdminId,
          note: input.note ?? null,
        },
      });

      return this.toInvestigation(row);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Investigations are Admin-only (Req 14.6) — reject any other role. */
  private assertAdmin(role: string): void {
    if (role !== 'ADMIN') {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: 'Only an Admin may manage investigation cases.',
      });
    }
  }

  /** Map a persisted Investigation row to the validated wire shape. */
  private toInvestigation(row: {
    id: string;
    lotId: string;
    clientId: string;
    itemTypeId: string;
    shortfallQty: number;
    originStage: string;
    responsibleUserId: string | null;
    status: string;
    createdAt: Date;
    updatedAt: Date;
  }): Investigation {
    return investigationSchema.parse({
      id: row.id,
      lotId: row.lotId,
      clientId: row.clientId,
      itemTypeId: row.itemTypeId,
      shortfallQty: row.shortfallQty,
      originStage: row.originStage,
      responsibleUserId: row.responsibleUserId ?? null,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }
}
