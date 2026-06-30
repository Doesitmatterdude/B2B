/* eslint-disable no-console */
import { PrismaClient, Prisma } from '@prisma/client';

/**
 * Database seed (Requirement 2.1 task).
 *
 * Because every table has FORCE ROW LEVEL SECURITY, the seed runs inside a
 * transaction that first sets the same session GUCs the application uses
 * (`app.tenant_id`, `app.role = ADMIN`, `app.client_scope = ''`). As ADMIN the
 * tenant-only policies admit writes whose `tenantId` equals the seeded tenant.
 *
 * The seed is idempotent: it checks for existing rows before inserting.
 */

const prisma = new PrismaClient();

// Single Operator Tenant for this build (reserved for future multi-operator scale).
const TENANT_ID = '00000000-0000-4000-8000-000000000001';

/** Set the transaction-local RLS context to an Admin of the seed tenant. */
async function setSeedContext(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$queryRaw`select set_config('app.tenant_id', ${TENANT_ID}, true)`;
  await tx.$queryRaw`select set_config('app.role', ${'ADMIN'}, true)`;
  await tx.$queryRaw`select set_config('app.client_scope', ${''}, true)`;
}

async function main(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await setSeedContext(tx);

    // ── Settings: tenant-wide defaults ───────────────────────────────────────
    const settingDefaults: Array<{
      key:
        | 'SHORTFALL_THRESHOLD'
        | 'OTP_IP_RATE_LIMIT'
        | 'MEDIA_MAX_BYTES'
        | 'SIGNED_URL_TTL_SECONDS';
      valueInt: number;
    }> = [
      { key: 'SHORTFALL_THRESHOLD', valueInt: 5 },
      { key: 'OTP_IP_RATE_LIMIT', valueInt: 10 },
      { key: 'MEDIA_MAX_BYTES', valueInt: 10_485_760 },
      { key: 'SIGNED_URL_TTL_SECONDS', valueInt: 300 },
    ];
    for (const s of settingDefaults) {
      const existing = await tx.setting.findFirst({
        where: { tenantId: TENANT_ID, clientId: null, key: s.key },
      });
      if (!existing) {
        await tx.setting.create({
          data: { tenantId: TENANT_ID, key: s.key, valueInt: s.valueInt },
        });
      }
    }

    // ── Admin user ────────────────────────────────────────────────────────────
    const adminEmail = 'admin@bucato.example';
    const admin = await tx.user.findUnique({ where: { email: adminEmail } });
    if (!admin) {
      await tx.user.create({
        data: {
          tenantId: TENANT_ID,
          role: 'ADMIN',
          name: 'Bucato Admin',
          email: adminEmail,
          // Placeholder Argon2id hash for "ChangeMe!123" — replaced on first real login flow.
          passwordHash:
            '$argon2id$v=19$m=65536,t=3,p=4$c2VlZHNlZWRzZWVkc2VlZA$3l1m3nT5Pl4c3h0ld3rH4shV4lu3Byte5xx',
        },
      });
    }

    // ── Item Type Catalog ──────────────────────────────────────────────────────
    const itemNames = ['Bedsheet', 'Towel', 'Pillow Cover', 'Uniform', 'Curtain'];
    const itemTypes: Record<string, string> = {};
    for (const name of itemNames) {
      let it = await tx.itemTypeCatalog.findFirst({
        where: { tenantId: TENANT_ID, name },
      });
      if (!it) {
        it = await tx.itemTypeCatalog.create({
          data: { tenantId: TENANT_ID, name },
        });
      }
      itemTypes[name] = it.id;
    }

    // ── Sample clients ──────────────────────────────────────────────────────────
    const clientSpecs: Array<{
      clientId: string;
      name: string;
      clientType:
        | 'HOTEL'
        | 'HOSTEL'
        | 'PG'
        | 'COACHING_CENTER'
        | 'SCHOOL';
      fastTat?: boolean;
    }> = [
      {
        clientId: '00000000-0000-4000-8000-0000000000a1',
        name: 'Grand Plaza Hotel',
        clientType: 'HOTEL',
        fastTat: true,
      },
      {
        clientId: '00000000-0000-4000-8000-0000000000a2',
        name: 'Sunrise Boys Hostel',
        clientType: 'HOSTEL',
      },
    ];

    for (const spec of clientSpecs) {
      let client = await tx.client.findUnique({
        where: { clientId: spec.clientId },
      });
      if (!client) {
        client = await tx.client.create({
          data: {
            id: spec.clientId, // Client.id == clientId (Client Scope == own id)
            tenantId: TENANT_ID,
            clientId: spec.clientId,
            name: spec.name,
            clientType: spec.clientType,
            fastTat: spec.fastTat ?? false,
          },
        });

        // Configure two item columns per client.
        await tx.clientItemColumn.create({
          data: {
            tenantId: TENANT_ID,
            clientId: client.id,
            itemTypeId: itemTypes['Bedsheet'],
            position: 0,
          },
        });
        await tx.clientItemColumn.create({
          data: {
            tenantId: TENANT_ID,
            clientId: client.id,
            itemTypeId: itemTypes['Towel'],
            position: 1,
          },
        });

        // Two fixed weekdays (pickup Mon / delivery Thu).
        await tx.clientSchedule.createMany({
          data: [
            { tenantId: TENANT_ID, clientId: client.id, weekday: 1, kind: 'PICKUP' },
            { tenantId: TENANT_ID, clientId: client.id, weekday: 4, kind: 'DELIVERY' },
          ],
        });
      }

      // A bag for the hostel client (bag-eligible type).
      if (spec.clientType === 'HOSTEL') {
        const bag = await tx.clientBag.findFirst({
          where: { tenantId: TENANT_ID, tagNumber: 'BAG-0001' },
        });
        if (!bag) {
          await tx.clientBag.create({
            data: {
              tenantId: TENANT_ID,
              clientId: spec.clientId,
              label: 'Block A Bag',
              tagNumber: 'BAG-0001',
              status: 'ACTIVE',
            },
          });
        }
      }
    }
  });

  console.log('Seed complete for tenant', TENANT_ID);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
