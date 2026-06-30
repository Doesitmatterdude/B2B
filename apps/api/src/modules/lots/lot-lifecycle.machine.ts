import { LOT_STATUS_ORDER, type LotStatus } from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';

/**
 * Nine-stage lot-lifecycle state machine (design "Nine-Stage Lot Lifecycle";
 * Requirement 13). This is a FOCUSED forward-by-one implementation introduced
 * with the wash pipeline (task 18.2): it enforces that a transition advances by
 * exactly one status and exposes the ordering primitives. The full lifecycle
 * (Admin backward override with reason, DELIVERED-with-pending gating) EXTENDS
 * this in task 21.3 — the helpers here are written so that extension only adds
 * cases and never has to change the forward-by-one contract.
 */

/** Position of `status` in the ordered nine-stage lifecycle. */
export function lotStatusIndex(status: LotStatus): number {
  return LOT_STATUS_ORDER.indexOf(status);
}

/** The immediate successor of `status`, or null at the terminal COMPLETED. */
export function nextLotStatus(status: LotStatus): LotStatus | null {
  const index = lotStatusIndex(status);
  if (index < 0 || index >= LOT_STATUS_ORDER.length - 1) return null;
  return LOT_STATUS_ORDER[index + 1];
}

/** Is `to` exactly one step forward from `from` in the lifecycle order? */
export function isForwardByOne(from: LotStatus, to: LotStatus): boolean {
  const fromIndex = lotStatusIndex(from);
  const toIndex = lotStatusIndex(to);
  return fromIndex >= 0 && toIndex === fromIndex + 1;
}

/**
 * Is `to` strictly EARLIER than `from` in the lifecycle order (a backward move)?
 * A backward transition is Admin-only and requires an override reason recorded
 * to the Audit_Log (Req 13.3, 13.4) — see {@link LotsService.transition}.
 */
export function isBackward(from: LotStatus, to: LotStatus): boolean {
  const fromIndex = lotStatusIndex(from);
  const toIndex = lotStatusIndex(to);
  return fromIndex >= 0 && toIndex >= 0 && toIndex < fromIndex;
}

/**
 * Assert that advancing `from` → `to` is a legal forward-by-one transition,
 * throwing the design's `INVALID_TRANSITION` (409) otherwise (Req 13.1, 13.2).
 * A skip-ahead or any non-forward target is rejected and the caller retains the
 * current status. (Admin backward override is layered on in task 21.3.)
 */
export function assertForwardByOne(from: LotStatus, to: LotStatus): void {
  if (!isForwardByOne(from, to)) {
    throw new AppException('INVALID_TRANSITION', {
      detail: `A lot may only advance by exactly one status (from ${from}); ${to} is not the immediate successor.`,
      errors: { targetStatus: [`Expected ${nextLotStatus(from) ?? 'no further status'}`] },
    });
  }
}
