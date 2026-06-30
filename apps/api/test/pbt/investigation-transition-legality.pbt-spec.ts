import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import {
  InvestigationStatus,
  isLegalInvestigationTransition,
  type InvestigationStatusValue,
} from '@bls/shared';
import { AppException } from '../../src/common/errors/error-codes';
import { assertLegalInvestigationTransition } from '../../src/modules/investigations/investigation.machine';
import {
  adminPrincipal,
  buildInvestigationsHarness,
} from './investigations-mem';

// Feature: bucato-laundry-service, Property 15: Investigation transition
// legality — For any Investigation status change, the change is accepted if and
// only if it is one of Open→Investigating, Investigating→Recovered,
// Investigating→Compensation, Recovered→Closed, or Compensation→Closed; any
// other transition is rejected and the current status is retained.
// Validates: Requirements 14.2, 14.4, 14.5

/** The complete, hand-written legal-transition set — the test's oracle. */
const LEGAL_PAIRS: ReadonlySet<string> = new Set([
  'OPEN->INVESTIGATING',
  'INVESTIGATING->RECOVERED',
  'INVESTIGATING->COMPENSATION',
  'RECOVERED->CLOSED',
  'COMPENSATION->CLOSED',
]);

const statusArb = fc.constantFrom(
  ...(InvestigationStatus.options as InvestigationStatusValue[]),
);

describe('Property 15: investigation transition legality', () => {
  it('the pure machine accepts a transition iff it is one of the legal edges', () => {
    fc.assert(
      fc.property(
        statusArb,
        statusArb,
        (from: InvestigationStatusValue, to: InvestigationStatusValue) => {
          const expectedLegal = LEGAL_PAIRS.has(`${from}->${to}`);

          // Pure predicate agrees with the oracle.
          expect(isLegalInvestigationTransition(from, to)).toBe(expectedLegal);

          // The assert wrapper throws INVALID_TRANSITION exactly when illegal.
          if (expectedLegal) {
            expect(() =>
              assertLegalInvestigationTransition(from, to),
            ).not.toThrow();
          } else {
            let thrown: unknown;
            try {
              assertLegalInvestigationTransition(from, to);
            } catch (err) {
              thrown = err;
            }
            expect(thrown).toBeInstanceOf(AppException);
            expect((thrown as AppException).code).toBe('INVALID_TRANSITION');
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('the service applies legal changes (appending an event) and retains status on illegal ones', async () => {
    await fc.assert(
      fc.asyncProperty(
        statusArb,
        statusArb,
        fc.option(fc.string({ maxLength: 1000 }), { nil: undefined }),
        async (
          from: InvestigationStatusValue,
          to: InvestigationStatusValue,
          note: string | undefined,
        ) => {
          const { investigations, db } = buildInvestigationsHarness();
          const tenantId = randomUUID();
          const clientId = randomUUID();
          const id = db.seedInvestigation({ tenantId, clientId, status: from });
          const principal = adminPrincipal(tenantId);

          const expectedLegal = LEGAL_PAIRS.has(`${from}->${to}`);

          if (expectedLegal) {
            const result = await investigations.changeStatus(principal, id, {
              toStatus: to,
              note,
            });
            // Accepted: status advanced and persisted.
            expect(result.status).toBe(to);
            expect(db.byId(id)?.status).toBe(to);
            // Exactly one event appended recording from→to (Req 14.3).
            const events = db.eventsFor(id);
            expect(events).toHaveLength(1);
            expect(events[0].fromStatus).toBe(from);
            expect(events[0].toStatus).toBe(to);
            expect(events[0].actingAdminId).toBe(principal.userId);
            return;
          }

          // Rejected: INVALID_TRANSITION, current status retained, no event.
          let thrown: unknown;
          try {
            await investigations.changeStatus(principal, id, { toStatus: to });
          } catch (err) {
            thrown = err;
          }
          expect(thrown).toBeInstanceOf(AppException);
          expect((thrown as AppException).code).toBe('INVALID_TRANSITION');
          expect(db.byId(id)?.status).toBe(from);
          expect(db.eventsFor(id)).toHaveLength(0);
        },
      ),
      { numRuns: 150 },
    );
  });
});
