import {
  INVESTIGATION_TRANSITIONS,
  isLegalInvestigationTransition,
  nextInvestigationStatuses,
  type InvestigationStatusValue,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';

/**
 * Investigation case-lifecycle state machine (Requirement 14.4, 14.5; design
 * Property 15). It enforces that an Investigation may move ONLY along the legal
 * edges Open→Investigating, Investigating→Recovered, Investigating→Compensation,
 * Recovered→Closed, and Compensation→Closed.
 *
 * The legal-transition graph itself lives in `@bls/shared`
 * ({@link INVESTIGATION_TRANSITIONS}) so the API machine and the web admin
 * portal share one source of truth; this module wraps the pure predicate with
 * the domain `INVALID_TRANSITION` (409) error used by {@link InvestigationsService}.
 */

/** Re-export the pure predicate so callers/tests can import from the machine. */
export { isLegalInvestigationTransition, nextInvestigationStatuses };

/**
 * Assert that changing an Investigation's status `from` → `to` is one of the
 * legal transitions, throwing `INVALID_TRANSITION` (409) otherwise (Req 14.5).
 * On rejection the caller retains the current status (nothing is persisted).
 */
export function assertLegalInvestigationTransition(
  from: InvestigationStatusValue,
  to: InvestigationStatusValue,
): void {
  if (!isLegalInvestigationTransition(from, to)) {
    const allowed = nextInvestigationStatuses(from);
    throw new AppException('INVALID_TRANSITION', {
      detail: `An investigation in ${from} may not transition to ${to}.`,
      errors: {
        toStatus: [
          allowed.length > 0
            ? `Expected one of: ${allowed.join(', ')}`
            : `${from} is a terminal status; no further transitions are permitted`,
        ],
      },
    });
  }
}
