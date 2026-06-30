import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { SETTING_FALLBACK_DEFAULTS } from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';
import { SettingsService } from './settings.service';

/**
 * Unit tests for the Setting management service (task 11.2).
 *
 * Validates the behaviour called out by the task — setting `resolve` precedence:
 *   per-client override  beats  tenant-wide default  beats  hardcoded fallback
 * (Req 10.6, 21.3, 21.4) — plus the upsert/list round-trip.
 *
 * The settings logic (RBAC layering, override precedence, fallback defaults) is
 * the real production code; only the persistence boundary is replaced by a
 * deterministic in-memory store, mirroring the project's existing unit tests.
 * The real {@link TenancyService} and {@link RbacService} are used unmodified.
 */

interface SettingRow {
  id: string;
  tenantId: string;
  clientId: string | null;
  key: string;
  valueInt: number | null;
  valueStr: string | null;
  deletedAt: Date | null;
}

interface ClientRow {
  id: string;
  tenantId: string;
}

/** Minimal in-memory stand-in for the Prisma slice the settings service uses. */
class InMemoryDb {
  readonly clients: ClientRow[] = [];
  readonly settings: SettingRow[] = [];

  seedClient(tenantId: string, id: string): void {
    this.clients.push({ id, tenantId });
  }

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const client = {
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId,
        );
        return row ? { id: row.id } : null;
      },
    };
    const setting = {
      async findFirst(args: {
        where: { key: string; clientId: string | null };
      }) {
        const row = db.settings.find(
          (s) =>
            s.tenantId === tenantId &&
            s.deletedAt === null &&
            s.key === args.where.key &&
            s.clientId === args.where.clientId,
        );
        return row ? { ...row } : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const d = args.data;
        const row: SettingRow = {
          id: d.id as string,
          tenantId: d.tenantId as string,
          clientId: (d.clientId as string | null) ?? null,
          key: d.key as string,
          valueInt: (d.valueInt as number | null) ?? null,
          valueStr: (d.valueStr as string | null) ?? null,
          deletedAt: null,
        };
        db.settings.push(row);
        return { ...row };
      },
      async update(args: { where: { id: string }; data: { valueInt: number } }) {
        const row = db.settings.find((s) => s.id === args.where.id);
        if (!row) throw new Error('not found');
        row.valueInt = args.data.valueInt;
        return { ...row };
      },
      async findMany() {
        return db.settings
          .filter((s) => s.tenantId === tenantId && s.deletedAt === null)
          .map((s) => ({ ...s }));
      },
    };
    return { client, setting } as unknown as Prisma.TransactionClient;
  }
}

const TENANT_ID = randomUUID();

function adminPrincipal(): AuthPrincipal {
  return { userId: randomUUID(), tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function buildService(): { service: SettingsService; db: InMemoryDb } {
  const db = new InMemoryDb();
  const service = new SettingsService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
  );
  return { service, db };
}

describe('SettingsService', () => {
  describe('resolve precedence: override > default > fallback (Req 10.6, 21.3, 21.4)', () => {
    it('falls back to the hardcoded default when no row exists', async () => {
      const { service } = buildService();
      const resolved = await service.resolve(adminPrincipal(), 'SHORTFALL_THRESHOLD');
      expect(resolved.value).toBe(SETTING_FALLBACK_DEFAULTS.SHORTFALL_THRESHOLD);
      expect(resolved.source).toBe('FALLBACK');
    });

    it('uses the tenant-wide default over the fallback', async () => {
      const { service } = buildService();
      await service.upsert(adminPrincipal(), {
        key: 'SHORTFALL_THRESHOLD',
        valueInt: 9,
      });

      const resolved = await service.resolve(adminPrincipal(), 'SHORTFALL_THRESHOLD');
      expect(resolved.value).toBe(9);
      expect(resolved.source).toBe('TENANT_DEFAULT');
    });

    it('uses a per-client override over the tenant default', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);

      await service.upsert(adminPrincipal(), { key: 'SHORTFALL_THRESHOLD', valueInt: 9 });
      await service.upsert(adminPrincipal(), {
        key: 'SHORTFALL_THRESHOLD',
        valueInt: 3,
        clientId,
      });

      const forClient = await service.resolve(
        adminPrincipal(),
        'SHORTFALL_THRESHOLD',
        clientId,
      );
      expect(forClient.value).toBe(3);
      expect(forClient.source).toBe('CLIENT_OVERRIDE');

      // A different client (no override) still sees the tenant default.
      const otherClient = randomUUID();
      db.seedClient(TENANT_ID, otherClient);
      const forOther = await service.resolve(
        adminPrincipal(),
        'SHORTFALL_THRESHOLD',
        otherClient,
      );
      expect(forOther.value).toBe(9);
      expect(forOther.source).toBe('TENANT_DEFAULT');
    });

    it('resolves each supported key independently to its own fallback', async () => {
      const { service } = buildService();
      for (const key of [
        'SHORTFALL_THRESHOLD',
        'OTP_IP_RATE_LIMIT',
        'MEDIA_MAX_BYTES',
        'SIGNED_URL_TTL_SECONDS',
      ] as const) {
        const resolved = await service.resolve(adminPrincipal(), key);
        expect(resolved.value).toBe(SETTING_FALLBACK_DEFAULTS[key]);
        expect(resolved.source).toBe('FALLBACK');
      }
    });
  });

  describe('upsert/list round-trip', () => {
    it('updates an existing row in place rather than duplicating it', async () => {
      const { service } = buildService();
      await service.upsert(adminPrincipal(), { key: 'MEDIA_MAX_BYTES', valueInt: 1000 });
      await service.upsert(adminPrincipal(), { key: 'MEDIA_MAX_BYTES', valueInt: 2000 });

      const listed = await service.list(adminPrincipal());
      const mediaRows = listed.filter((s) => s.key === 'MEDIA_MAX_BYTES');
      expect(mediaRows).toHaveLength(1);
      expect(mediaRows[0].valueInt).toBe(2000);
    });

    it('keeps the tenant default and a per-client override as distinct rows', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);

      await service.upsert(adminPrincipal(), { key: 'SIGNED_URL_TTL_SECONDS', valueInt: 600 });
      await service.upsert(adminPrincipal(), {
        key: 'SIGNED_URL_TTL_SECONDS',
        valueInt: 120,
        clientId,
      });

      const listed = await service.list(adminPrincipal());
      const ttlRows = listed.filter((s) => s.key === 'SIGNED_URL_TTL_SECONDS');
      expect(ttlRows).toHaveLength(2);
      expect(ttlRows.some((r) => r.clientId === null && r.valueInt === 600)).toBe(true);
      expect(ttlRows.some((r) => r.clientId === clientId && r.valueInt === 120)).toBe(true);
    });
  });

  describe('scope + RBAC enforcement', () => {
    it('rejects a per-client override for an unknown client with CROSS_SCOPE', async () => {
      const { service } = buildService();
      await expect(
        service.upsert(adminPrincipal(), {
          key: 'SHORTFALL_THRESHOLD',
          valueInt: 2,
          clientId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'CROSS_SCOPE' });
    });

    it('denies a non-admin role at the service layer (Req 2.6)', async () => {
      const { service } = buildService();
      const worker: AuthPrincipal = {
        userId: randomUUID(),
        tenantId: TENANT_ID,
        role: 'TAGGER',
        clientScope: [randomUUID()],
      };
      await expect(
        service.upsert(worker, { key: 'SHORTFALL_THRESHOLD', valueInt: 2 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
    });
  });
});
