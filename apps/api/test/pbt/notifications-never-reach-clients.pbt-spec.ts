import fc from 'fast-check';
import { WORKER_ROLES, type Role } from '@bls/shared';
import {
  NOTIFIABLE_ROLES,
  selectRecipients,
  type RecipientCandidate,
} from '../../src/modules/notifications/recipient-resolution';

// Feature: bucato-laundry-service, Property 24: Notifications never reach
// clients — For any raised Admin_Alert, the resolved recipient set contains only
// Admin and Worker users and never contains a Client.
// Validates: Requirements 19.1, 19.2

const ALL_ROLES: Role[] = ['ADMIN', ...WORKER_ROLES];

/** A candidate that is a real Admin/Worker User. */
const userCandidateArb: fc.Arbitrary<RecipientCandidate> = fc.record({
  id: fc.uuid(),
  party: fc.constant<'USER'>('USER'),
  role: fc.constantFrom(...ALL_ROLES),
  isActive: fc.boolean(),
  relevant: fc.boolean(),
});

/** A candidate that is a Client — must NEVER be selected. */
const clientCandidateArb: fc.Arbitrary<RecipientCandidate> = fc.record({
  id: fc.uuid(),
  party: fc.constant<'CLIENT'>('CLIENT'),
  isActive: fc.boolean(),
  relevant: fc.boolean(),
});

/** A generated mix of users (any role) and clients. */
const candidatesArb = fc.array(fc.oneof(userCandidateArb, clientCandidateArb), {
  maxLength: 40,
});

describe('Property 24: notifications never reach clients', () => {
  it('resolves only Admin/Worker users and never a Client', () => {
    fc.assert(
      fc.property(candidatesArb, (candidates) => {
        const clientIds = new Set(
          candidates.filter((c) => c.party === 'CLIENT').map((c) => c.id),
        );

        const recipients = selectRecipients(candidates);

        for (const r of recipients) {
          // Only User parties, only notifiable roles, never a Client.
          expect(r.party).toBe('USER');
          expect(NOTIFIABLE_ROLES).toContain(r.role);
          expect(clientIds.has(r.id)).toBe(false);
        }

        // No Client id leaks into the recipient set under any input.
        const recipientIds = new Set(recipients.map((r) => r.id));
        for (const clientId of clientIds) {
          expect(recipientIds.has(clientId)).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('selects exactly the active Admins and active relevant Workers (soundness + completeness)', () => {
    fc.assert(
      fc.property(candidatesArb, (candidates) => {
        const recipients = selectRecipients(candidates);
        const selected = new Set(recipients.map((r) => r.id));

        for (const c of candidates) {
          const qualifies =
            c.party === 'USER' &&
            c.isActive &&
            (c.role === 'ADMIN' ||
              ((WORKER_ROLES as string[]).includes(c.role ?? '') &&
                c.relevant));
          expect(selected.has(c.id)).toBe(qualifies);
        }
      }),
      { numRuns: 200 },
    );
  });
});
