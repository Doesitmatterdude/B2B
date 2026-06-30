import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { adminPrincipal, buildBagsService } from './bags-mem';

// Feature: bucato-laundry-service, Property 16: Bag tag-number uniqueness —
// For any set of Bags, creating or updating a Bag with a tag number already
// assigned to an existing Bag is rejected and all existing Bag records remain
// unchanged (no two Bags share a tag number).
// Validates: Requirements 7.4

/**
 * A sequence of bag-assign attempts whose tag numbers are drawn from a small
 * pool, so collisions are frequent. Each attempt also carries a distinct label
 * so we can prove the FIRST bag for a tag is left unchanged when a later
 * duplicate is rejected.
 */
const attemptsArb = fc.array(
  fc.record({
    tag: fc.constantFrom('TAG-A', 'TAG-B', 'TAG-C', 'TAG-D'),
    label: fc.string({ minLength: 1, maxLength: 100 }),
  }),
  { minLength: 1, maxLength: 12 },
);

describe('Property 16: bag tag-number uniqueness', () => {
  it('rejects a duplicate tag number and leaves existing bags unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(attemptsArb, async (attempts) => {
        const { service, db } = buildBagsService();
        const tenantId = randomUUID();
        const principal = adminPrincipal(tenantId);

        // Eligible (Hostel) client so assignment is permitted on the type axis.
        const clientId = db.seedClient(tenantId, 'HOSTEL');

        // The first bag successfully created for each tag (its immutable record).
        const firstByTag = new Map<string, { id: string; label: string }>();

        for (const attempt of attempts) {
          if (firstByTag.has(attempt.tag)) {
            // Duplicate tag: must be rejected with TAG_NUMBER_DUPLICATE.
            const before = db.bags.map((b) => ({ ...b }));
            await expect(
              service.assign(principal, clientId, {
                label: attempt.label,
                description: '',
                tagNumber: attempt.tag,
                status: 'ACTIVE',
              }),
            ).rejects.toMatchObject({ code: 'TAG_NUMBER_DUPLICATE' });

            // No bag was added or mutated by the rejected attempt.
            expect(db.bags.map((b) => ({ ...b }))).toEqual(before);
            // The original bag for this tag is unchanged.
            const original = firstByTag.get(attempt.tag)!;
            const stored = db.bags.find((b) => b.id === original.id)!;
            expect(stored.label).toBe(original.label);
            expect(stored.tagNumber).toBe(attempt.tag);
          } else {
            const created = await service.assign(principal, clientId, {
              label: attempt.label,
              description: '',
              tagNumber: attempt.tag,
              status: 'ACTIVE',
            });
            expect(created.tagNumber).toBe(attempt.tag);
            firstByTag.set(attempt.tag, { id: created.id, label: created.label });
          }
        }

        // Exactly one bag exists per distinct tag — no two bags share a tag.
        const tags = db.bags.map((b) => b.tagNumber);
        expect(new Set(tags).size).toBe(tags.length);
        expect(db.bags.length).toBe(firstByTag.size);
      }),
      { numRuns: 200 },
    );
  });
});
