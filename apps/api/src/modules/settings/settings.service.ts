import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  SETTING_FALLBACK_DEFAULTS,
  resolvedSettingSchema,
  settingSchema,
  upsertSettingSchema,
  type ResolvedSetting,
  type Setting,
  type SettingKey,
  type UpsertSetting,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';

/** Fields selected when returning a {@link Setting} to callers. */
const SETTING_SELECT = {
  id: true,
  key: true,
  clientId: true,
  valueInt: true,
  valueStr: true,
} as const;

/**
 * Setting management service (Requirements 10.6, 21.3, 21.4).
 *
 * Reads/writes `Setting` rows with tenant-wide defaults plus optional per-client
 * overrides, and exposes a {@link resolve} precedence helper that later
 * milestones consume — the reconciliation `SHORTFALL_THRESHOLD` (M3, Req 10.6)
 * and the media `MEDIA_MAX_BYTES` / `SIGNED_URL_TTL_SECONDS` limits (M7,
 * Req 21.3/21.4), plus the `OTP_IP_RATE_LIMIT` per-IP throttle (Req 1.14).
 *
 * Resolution precedence (design "Data Model Notes" > Setting):
 *   per-client override  ->  tenant-wide default  ->  hardcoded fallback
 * The hardcoded fallback ({@link SETTING_FALLBACK_DEFAULTS}) guarantees a usable
 * value even before any Setting row exists.
 *
 * Conventions mirror the other M1 admin modules: the controller is thin, logic
 * lives here, and every data access is wrapped in `ContextService.runInContext`
 * so role-aware Postgres RLS scopes `Setting` rows to the request's Operator
 * Tenant. `@Roles('ADMIN')` gates the routes; this service re-checks the
 * `SETTINGS_MANAGE` capability via {@link RbacService}.
 */
@Injectable()
export class SettingsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Upsert a Setting (Req 10.6, 21.3, 21.4). Omitting `clientId` writes the
   * tenant-wide default row; providing it writes a per-client override. The
   * `(tenantId, clientId, key)` triple identifies the row: an existing
   * non-deleted row is updated in place, otherwise a new one is created.
   */
  async upsert(
    principal: AuthPrincipal | undefined,
    input: UpsertSetting,
  ): Promise<Setting> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SETTINGS_MANAGE');

    const data = upsertSettingSchema.parse(input);
    const clientId = data.clientId ?? null;

    return this.context.runInContext(ctx, async (tx) => {
      // A per-client override must target a client in the authorized scope.
      if (clientId) {
        const client = await tx.client.findUnique({
          where: { id: clientId },
          select: { id: true },
        });
        if (!client) {
          throw new AppException('CROSS_SCOPE', {
            detail: 'Target client does not exist in the authorized scope.',
          });
        }
      }

      const existing = await tx.setting.findFirst({
        where: { key: data.key, clientId },
        select: { id: true },
      });

      const row = existing
        ? await tx.setting.update({
            where: { id: existing.id },
            data: { valueInt: data.valueInt },
            select: SETTING_SELECT,
          })
        : await tx.setting.create({
            data: {
              id: randomUUID(),
              tenantId: ctx.tenantId,
              clientId,
              key: data.key,
              valueInt: data.valueInt,
            },
            select: SETTING_SELECT,
          });

      return settingSchema.parse(row);
    });
  }

  /**
   * List all Setting rows for the tenant (both tenant-wide defaults and
   * per-client overrides). Tenant-scoped by RLS; soft-deleted rows excluded by
   * the read middleware.
   */
  async list(principal: AuthPrincipal | undefined): Promise<Setting[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SETTINGS_MANAGE');

    return this.context.runInContext(ctx, async (tx) => {
      const rows = await tx.setting.findMany({
        orderBy: [{ key: 'asc' }, { clientId: 'asc' }],
        select: SETTING_SELECT,
      });
      return rows.map((row) => settingSchema.parse(row));
    });
  }

  /**
   * Resolve a Setting value for an HTTP caller (Req 10.6, 21.3, 21.4). Opens its
   * own tenant-scoped transaction and applies the override -> default -> fallback
   * precedence.
   */
  async resolve(
    principal: AuthPrincipal | undefined,
    key: SettingKey,
    clientId?: string,
  ): Promise<ResolvedSetting> {
    const ctx = this.tenancy.resolveContext(principal);
    return this.resolveWithContext(ctx, key, clientId);
  }

  /**
   * Resolve a Setting value for an internal caller that already holds a
   * {@link RequestContext} (e.g. reconciliation in M3). Opens its own
   * tenant-scoped transaction so it can be called standalone.
   */
  async resolveWithContext(
    ctx: RequestContext,
    key: SettingKey,
    clientId?: string,
  ): Promise<ResolvedSetting> {
    return this.context.runInContext(ctx, (tx) =>
      this.resolveWithTx(tx, key, clientId),
    );
  }

  /**
   * Resolve a Setting value inside an EXISTING transaction (the form later
   * milestones use to avoid nested transactions — e.g. the reconciliation
   * service reading `SHORTFALL_THRESHOLD` within the Stage 3 transaction).
   *
   * Precedence (Req 10.6): a per-client override (when `clientId` is given and a
   * row with a non-null `valueInt` exists) wins; otherwise the tenant-wide
   * default row; otherwise the hardcoded fallback in
   * {@link SETTING_FALLBACK_DEFAULTS}. RLS still scopes the rows seen here to the
   * surrounding transaction's tenant context.
   */
  async resolveWithTx(
    tx: Prisma.TransactionClient,
    key: SettingKey,
    clientId?: string,
  ): Promise<ResolvedSetting> {
    if (clientId) {
      const override = await tx.setting.findFirst({
        where: { key, clientId },
        select: { valueInt: true },
      });
      if (override?.valueInt !== undefined && override?.valueInt !== null) {
        return resolvedSettingSchema.parse({
          key,
          clientId,
          value: override.valueInt,
          source: 'CLIENT_OVERRIDE',
        });
      }
    }

    const tenantDefault = await tx.setting.findFirst({
      where: { key, clientId: null },
      select: { valueInt: true },
    });
    if (tenantDefault?.valueInt !== undefined && tenantDefault?.valueInt !== null) {
      return resolvedSettingSchema.parse({
        key,
        clientId: clientId ?? null,
        value: tenantDefault.valueInt,
        source: 'TENANT_DEFAULT',
      });
    }

    return resolvedSettingSchema.parse({
      key,
      clientId: clientId ?? null,
      value: SETTING_FALLBACK_DEFAULTS[key],
      source: 'FALLBACK',
    });
  }
}
