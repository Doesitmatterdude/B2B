import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { BAG_ELIGIBLE_CLIENT_TYPES, type ClientType } from '@bls/shared';
import { clientTypeArb } from './generators';
import { adminPrincipal, buildBagsService } from './bags-mem';

// Feature: bucato-laundry-service, Property 17: Bag assignment restricted to
// Hostel/PG — For any Client, a Bag assignment is accepted if and only if the
// Client's type is Hostel or PG; otherwise it is rejected and the Client record
// is unchanged.
// Validates: Requirements 7.2

const isEligible = (t: ClientType): boolean =>
  BAG_ELIGIBLE_CLIENT_TYPES.includes(t);

describe('Property 17: bag assignment restricted to Hostel/PG', () => {
  it('accepts a bag assignment iff the client type is Hostel or PG', async () => {
    await fc.assert(
      fc.asyncProperty(
        clientTypeArb,
        fc.string({ minLength: 1, maxLength: 100 }),
        async (clientType, label) => {
          const { service, db } = buildBagsService();
          const tenantId = randomUUID();
          const principal = adminPrincipal(tenantId);
          const clientId = db.seedClient(tenantId, clientType);
          const tagNumber = `TAG-${randomUUID()}`;

          const input = { label, description: '', tagNumber, status: 'ACTIVE' as const };

          if (isEligible(clientType)) {
            const created = await service.assign(principal, clientId, input);
            expect(created.clientId).toBe(clientId);
            expect(db.bags).toHaveLength(1);
          } else {
            await expect(
              service.assign(principal, clientId, input),
            ).rejects.toMatchObject({ code: 'BAG_NOT_ALLOWED' });
            // Rejected: no bag created, client record unchanged.
            expect(db.bags).toHaveLength(0);
            const client = db.clients.find((c) => c.id === clientId)!;
            expect(client.clientType).toBe(clientType);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
