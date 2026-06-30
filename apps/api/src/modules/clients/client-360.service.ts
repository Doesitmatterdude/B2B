import { Injectable } from '@nestjs/common';
import {
  ClientScheduleKind,
  client360Schema,
  clientSchema,
  type Client360,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/**
 * Client 360 view service (Requirement 4.7). Aggregates, for a single Client,
 * its profile, recurring schedule, item configuration, lots, complaints, and
 * outstanding issues (open investigations + unresolved pending items) into one
 * read model.
 *
 * Like {@link ClientsService} it is Admin-only at the service layer
 * (`CLIENT_MANAGE`) and reads inside a single tenant-scoped transaction so RLS
 * filters every joined table to the request's Operator Tenant.
 */
@Injectable()
export class Client360Service {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Build the Client 360 view for `clientId` (Req 4.7). Throws `CROSS_SCOPE`
   * (403) when the Client is not visible in the request's tenant scope.
   */
  async get(
    principal: AuthPrincipal | undefined,
    clientId: string,
  ): Promise<Client360> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    const view = await this.context.runInContext(ctx, async (tx) => {
      const profile = await tx.client.findUnique({
        where: { id: clientId },
        select: {
          id: true,
          clientId: true,
          name: true,
          clientType: true,
          address: true,
          contactPhone: true,
          isActive: true,
          fastTat: true,
        },
      });
      if (!profile) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }

      const [schedule, itemColumns, lots, complaints, investigations, pending] =
        await Promise.all([
          tx.clientSchedule.findMany({
            where: { clientId },
            orderBy: { kind: 'asc' },
            select: { weekday: true, kind: true },
          }),
          tx.clientItemColumn.findMany({
            where: { clientId },
            orderBy: { position: 'asc' },
            select: {
              itemTypeId: true,
              position: true,
              itemType: { select: { name: true } },
            },
          }),
          tx.lot.findMany({
            where: { clientId },
            orderBy: { createdAt: 'desc' },
            select: { id: true, status: true, createdAt: true },
          }),
          tx.complaint.findMany({
            where: { clientId },
            orderBy: { createdAt: 'desc' },
            select: { id: true, type: true, status: true, createdAt: true },
          }),
          // Outstanding issues: open (non-CLOSED) investigations …
          tx.investigation.findMany({
            where: { clientId, status: { not: 'CLOSED' } },
            select: { id: true, lotId: true, status: true },
          }),
          // … plus unresolved pending (Missing/Deferred) items.
          tx.pendingItem.findMany({
            where: { clientId, resolved: false },
            select: { id: true, lotId: true, kind: true },
          }),
        ]);

      const outstandingIssues = [
        ...investigations.map((inv) => ({
          id: inv.id,
          kind: 'INVESTIGATION',
          lotId: inv.lotId,
          status: inv.status,
        })),
        ...pending.map((p) => ({
          id: p.id,
          kind: `PENDING_${p.kind}`,
          lotId: p.lotId,
          status: 'UNRESOLVED',
        })),
      ];

      return {
        profile: clientSchema.parse(profile),
        schedule: schedule.map((s) => ({
          weekday: s.weekday,
          kind: ClientScheduleKind.parse(s.kind),
        })),
        itemColumns: itemColumns.map((c) => ({
          itemTypeId: c.itemTypeId,
          name: c.itemType.name,
          position: c.position,
        })),
        lots,
        complaints,
        outstandingIssues,
      };
    });

    return client360Schema.parse(view);
  }
}
