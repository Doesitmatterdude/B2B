import {
  stage2SubmissionSchema,
  type DiscrepancyKind,
  type Stage2Result,
} from '@bls/shared';
import { api } from '@/lib/api-client';

/** A classified discrepancy captured by the Tagger flow (Req 9.3). */
export interface TaggingDiscrepancy {
  itemTypeId: string;
  bagId: string | null;
  kind: DiscrepancyKind;
  quantity: number;
}

/** A recount line captured by the Tagger flow. */
export interface TaggingLine {
  itemTypeId: string;
  bagId: string | null;
  quantity: number;
}

/** Everything the Tagger flow has captured for one lot, ready to submit. */
export interface TaggingCaptured {
  lotId: string;
  idempotencyKey: string;
  baseVersion: number;
  recordedAt: string;
  lines: TaggingLine[];
  discrepancies: TaggingDiscrepancy[];
  /** Defects already carry an uploaded photo media id (Req 9.4). */
  defects: {
    itemTypeId: string;
    bagId: string | null;
    kind: string;
    note?: string;
    photoMediaId: string;
  }[];
}

/** Pluggable submit function so the flow is testable without real network I/O. */
export type SubmitTagging = (captured: TaggingCaptured) => Promise<Stage2Result>;

/**
 * Default Stage 2 submit (Req 9.*): validate the assembled payload against the
 * shared Stage 2 schema (so web and API agree on the wire shape), then POST it
 * to `/lots/:id/stage2` with the captured `Idempotency-Key` so a retry/replay
 * dedupes (Req 16.3) and a fresh key supersedes the prior count (Req 12.6).
 */
export const defaultSubmitTagging: SubmitTagging = async (captured) => {
  const submission = stage2SubmissionSchema.parse({
    idempotencyKey: captured.idempotencyKey,
    baseVersion: captured.baseVersion,
    recordedAt: captured.recordedAt,
    lines: captured.lines,
    discrepancies: captured.discrepancies,
    defects: captured.defects,
  });

  return api.post<Stage2Result>(`/lots/${captured.lotId}/stage2`, submission, {
    idempotencyKey: captured.idempotencyKey,
  });
};
