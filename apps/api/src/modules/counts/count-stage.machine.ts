import { COUNT_STAGE_ORDER, type CountStage } from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';

/**
 * Four-stage count-workflow state machine (design "Four-Stage Count State
 * Machine"; Requirement 12). Pure, stage-agnostic enforcement reused by every
 * stage service so the order/block rules cannot drift between stages:
 *
 *  - Order enforcement (12.1, 12.2): a submission for stage N is rejected unless
 *    stage N-1 is complete; the error NAMES the required preceding stage and no
 *    values are persisted.
 *  - Discrepancy block (12.3, 12.4): while a lot carries an unacknowledged
 *    discrepancy it is `blocked`, and any submission that would ADVANCE the lot
 *    to a not-yet-recorded stage is rejected — a re-submission (12.6) of an
 *    already-recorded stage remains allowed so the Tagger can correct counts.
 */

/** The immediately-preceding stage for each count stage (null for Stage 1). */
export const STAGE_PREDECESSOR: Readonly<Record<CountStage, CountStage | null>> =
  {
    STAGE_1: null,
    STAGE_2: 'STAGE_1',
    STAGE_3: 'STAGE_2',
    STAGE_4: 'STAGE_3',
  };

/** Human-facing label for a stage used in workflow-violation messages. */
export const STAGE_LABEL: Readonly<Record<CountStage, string>> = {
  STAGE_1: 'Stage 1 (Pickup)',
  STAGE_2: 'Stage 2 (Tagging)',
  STAGE_3: 'Stage 3 (Packing)',
  STAGE_4: 'Stage 4 (Delivery)',
};

/**
 * The recorded-completion + block state of a lot's count workflow, derived from
 * persisted `CountEntry` rows (a stage is complete iff it has at least one
 * non-superseded entry) plus the lot's `blocked` flag.
 */
export interface LotWorkflowState {
  /** Whether each stage has been recorded (has non-superseded count entries). */
  readonly completed: Readonly<Record<CountStage, boolean>>;
  /** The lot's discrepancy-block flag (Req 12.3). */
  readonly blocked: boolean;
}

/** Build a {@link LotWorkflowState} from the set of recorded stages. */
export function workflowState(
  recordedStages: Iterable<CountStage>,
  blocked: boolean,
): LotWorkflowState {
  const completed: Record<CountStage, boolean> = {
    STAGE_1: false,
    STAGE_2: false,
    STAGE_3: false,
    STAGE_4: false,
  };
  for (const stage of recordedStages) completed[stage] = true;
  return { completed, blocked };
}

/** Is `stage`'s immediately-preceding stage complete (or is it Stage 1)? */
export function predecessorComplete(
  stage: CountStage,
  state: LotWorkflowState,
): boolean {
  const predecessor = STAGE_PREDECESSOR[stage];
  return predecessor === null || state.completed[predecessor];
}

/**
 * Assert that a submission for `stage` is permitted by the workflow rules,
 * throwing the design's stable error codes otherwise:
 *
 *  - `WORKFLOW_VIOLATION` (409) naming the required preceding stage when the
 *    predecessor is not complete (Req 12.1, 12.2).
 *  - `DISCREPANCY_BLOCK` (409) when the lot is blocked AND this would advance
 *    the workflow to a stage that has not yet been recorded (Req 12.4); a
 *    re-submission of an already-recorded stage is allowed (Req 12.6).
 *
 * Callers MUST run this BEFORE persisting any count values for the stage.
 */
export function assertStageSubmittable(
  stage: CountStage,
  state: LotWorkflowState,
): void {
  const predecessor = STAGE_PREDECESSOR[stage];
  if (predecessor !== null && !state.completed[predecessor]) {
    throw new AppException('WORKFLOW_VIOLATION', {
      detail: `${STAGE_LABEL[stage]} cannot be recorded before ${STAGE_LABEL[predecessor]} is complete.`,
      errors: { stage: [`Requires ${STAGE_LABEL[predecessor]} first`] },
    });
  }

  // Block only an ADVANCEMENT to a new stage; permit re-submission/correction of
  // an already-recorded stage (Req 12.6) even while blocked.
  if (state.blocked && !state.completed[stage]) {
    throw new AppException('DISCREPANCY_BLOCK', {
      detail:
        'This lot has an unacknowledged discrepancy; the next stage is blocked until an Admin acknowledges it.',
    });
  }
}

/** Ordered list of count stages (re-exported for callers/tests). */
export const STAGE_ORDER: readonly CountStage[] = COUNT_STAGE_ORDER;
