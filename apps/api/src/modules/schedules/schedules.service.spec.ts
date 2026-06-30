import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { CLIENT_TYPE_COLOR, type ClientType } from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';
import { SchedulesService } from './schedules.service';

/**
 * Unit tests for the Schedule calendar service (task 9.2*).
 *
 * Validates the two behaviours called out by the task:
 *  - each Client_Type maps to the correct calendar color (Req 5.2)
 *  - holiday dates are excluded from generation for ALL clients (Req 5.4)
 *
 * The calendar logic (RBAC layering, week/day generation, holiday exclusion,
 * color mapping) is the real production code; only the persistence boundary is
 * replaced by a deterministic in-memory store (mirroring the clients/item-catalog
 * unit tests). The real {@link TenancyService} and {@link RbacService} are used
 * unmodified.
 *
 * Anchor week: any date in the week of 2023-12-31 (Sun) .. 2024-01-06 (Sat).
 * With a Sunday-anchored week the weekday->date mapping is:
 *   weekday 1 (Mon) -> 2024-01-01 ; weekday 4 (Thu) -> 2024-01-04.
 */

const TENANT_ID = randomUUID();
const ANCHOR = '2024-01-03'; // Wednesday in the anchor week
const MONDAY = '2024-01-01';
const THURSDAY = '2024-01-04';

interface ClientRow {
  id: string;
  tenantId: string;
  name: string;
  clientType: string;
  isActive: boolean;
  schedules: { weekday: number; kind: string; deletedAt: Date | null }[];
}

interface HolidayRow {
  id: string;
  tenantId: string;
  date: Date;
  reason: string | null;
  deletedAt: Date | null;
}

function isoToUtc(s: string): Date {
  return new Date(`${s}T00:00:00.000Z`);
}

/** Minimal in-memory stand-in for the Prisma slice the schedules service uses. */
class InMemoryDb {
  readonly clients: ClientRow[] = [];
  readonly holidays: HolidayRow[] = [];

  seedClient(
    clientType: ClientType,
    weekdays: { pickup: number; delivery: number },
    name = `Client-${clientType}`,
  ): string {
    const id = randomUUID();
    this.clients.push({
      id,
      tenantId: TENANT_ID,
      name,
      clientType,
      isActive: true,
      schedules: [
        { weekday: weekdays.pickup, kind: 'PICKUP', deletedAt: null },
        { weekday: weekdays.delivery, kind: 'DELIVERY', deletedAt: null },
      ],
    });
    return id;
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
      async findMany(args: {
        where?: { isActive?: boolean };
        select?: { schedules?: { where?: { deletedAt?: null } } };
      }) {
        return db.clients
          .filter((c) => c.tenantId === tenantId)
          .filter((c) =>
            args.where?.isActive === undefined
              ? true
              : c.isActive === args.where.isActive,
          )
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((c) => ({
            id: c.id,
            name: c.name,
            clientType: c.clientType,
            // Emulate the nested `where: { deletedAt: null }` filter.
            schedules: c.schedules
              .filter((s) => s.deletedAt === null)
              .map((s) => ({ weekday: s.weekday, kind: s.kind })),
          }));
      },
    };
    const holiday = {
      async findMany(args: { where?: { date?: { gte: Date; lte: Date } } }) {
        const gte = args.where?.date?.gte?.getTime() ?? -Infinity;
        const lte = args.where?.date?.lte?.getTime() ?? Infinity;
        return db.holidays
          .filter((h) => h.tenantId === tenantId && h.deletedAt === null)
          .filter((h) => h.date.getTime() >= gte && h.date.getTime() <= lte)
          .map((h) => ({ date: h.date }));
      },
      async findFirst(args: { where?: { date?: Date } }) {
        const target = args.where?.date?.getTime();
        const row = db.holidays.find(
          (h) =>
            h.tenantId === tenantId &&
            h.deletedAt === null &&
            h.date.getTime() === target,
        );
        return row ? { id: row.id } : null;
      },
      async upsert(args: {
        where: { tenantId_date: { tenantId: string; date: Date } };
        update: { reason: string | null; deletedAt: null };
        create: { tenantId: string; date: Date; reason: string | null };
      }) {
        const { tenantId: t, date } = args.where.tenantId_date;
        const existing = db.holidays.find(
          (h) => h.tenantId === t && h.date.getTime() === date.getTime(),
        );
        if (existing) {
          existing.reason = args.update.reason;
          existing.deletedAt = null;
          return { id: existing.id, date: existing.date, reason: existing.reason };
        }
        const row: HolidayRow = {
          id: randomUUID(),
          tenantId: args.create.tenantId,
          date: args.create.date,
          reason: args.create.reason,
          deletedAt: null,
        };
        db.holidays.push(row);
        return { id: row.id, date: row.date, reason: row.reason };
      },
    };
    return { client, holiday } as unknown as Prisma.TransactionClient;
  }
}

function adminPrincipal(): AuthPrincipal {
  return { userId: randomUUID(), tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function buildService(): { service: SchedulesService; db: InMemoryDb } {
  const db = new InMemoryDb();
  const service = new SchedulesService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
  );
  return { service, db };
}

describe('SchedulesService', () => {
  describe('color-codes each entry by Client_Type (Req 5.2)', () => {
    const cases: [ClientType, string][] = [
      ['HOTEL', 'Amber'],
      ['HOSTEL', 'Teal'],
      ['SCHOOL', 'Blue'],
      ['PG', 'Green'],
      ['COACHING_CENTER', 'Orange'],
    ];

    it.each(cases)(
      'maps %s to %s on the weekly calendar',
      async (clientType, expectedColor) => {
        const { service, db } = buildService();
        db.seedClient(clientType, { pickup: 1, delivery: 4 });

        const week = await service.week(adminPrincipal(), { date: ANCHOR });

        expect(week.entries).not.toHaveLength(0);
        for (const entry of week.entries) {
          expect(entry.color).toBe(expectedColor);
          expect(entry.color).toBe(CLIENT_TYPE_COLOR[clientType]);
        }
        // Both a PICKUP and a DELIVERY entry are generated on their weekdays.
        expect(week.entries.map((e) => `${e.date}:${e.kind}`)).toEqual(
          expect.arrayContaining([`${MONDAY}:PICKUP`, `${THURSDAY}:DELIVERY`]),
        );
      },
    );

    it('color-codes the daily route view by Client_Type (Req 5.2, 5.3)', async () => {
      const { service, db } = buildService();
      db.seedClient('HOSTEL', { pickup: 1, delivery: 4 });

      const day = await service.day(adminPrincipal(), { date: MONDAY });

      expect(day.isHoliday).toBe(false);
      expect(day.entries).toHaveLength(1);
      expect(day.entries[0].color).toBe('Teal');
      expect(day.entries[0].kind).toBe('PICKUP');
    });
  });

  describe('excludes holiday dates from generation for all clients (Req 5.4)', () => {
    it('omits every clients entries on a holiday from the weekly calendar', async () => {
      const { service, db } = buildService();
      db.seedClient('HOTEL', { pickup: 1, delivery: 4 }, 'Alpha Hotel');
      db.seedClient('SCHOOL', { pickup: 1, delivery: 4 }, 'Beta School');

      // Mark Monday (the shared pickup day) as a holiday.
      const holiday = await service.markHoliday(adminPrincipal(), { date: MONDAY });
      expect(holiday.date).toBe(MONDAY);

      const week = await service.week(adminPrincipal(), { date: ANCHOR });

      // No entry of ANY client falls on the holiday date.
      expect(week.entries.filter((e) => e.date === MONDAY)).toHaveLength(0);
      expect(week.holidays).toContain(MONDAY);
      // Non-holiday delivery entries (Thursday) remain for both clients.
      const thursday = week.entries.filter((e) => e.date === THURSDAY);
      expect(thursday).toHaveLength(2);
      expect(thursday.every((e) => e.kind === 'DELIVERY')).toBe(true);
    });

    it('returns an empty, flagged daily route on a holiday (Req 5.4)', async () => {
      const { service, db } = buildService();
      db.seedClient('PG', { pickup: 1, delivery: 4 });
      db.seedClient('COACHING_CENTER', { pickup: 1, delivery: 4 });
      await service.markHoliday(adminPrincipal(), { date: MONDAY, reason: 'Republic Day' });

      const holidayDay = await service.day(adminPrincipal(), { date: MONDAY });
      expect(holidayDay.isHoliday).toBe(true);
      expect(holidayDay.entries).toHaveLength(0);

      // A non-holiday day still lists scheduled clients.
      const normalDay = await service.day(adminPrincipal(), { date: THURSDAY });
      expect(normalDay.isHoliday).toBe(false);
      expect(normalDay.entries).toHaveLength(2);
    });

    it('denies schedule access for a non-admin role at the service layer (Req 2.6)', async () => {
      const { service } = buildService();
      const worker: AuthPrincipal = {
        userId: randomUUID(),
        tenantId: TENANT_ID,
        role: 'TAGGER',
        clientScope: [randomUUID()],
      };
      await expect(
        service.week(worker, { date: ANCHOR }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
    });
  });
});
