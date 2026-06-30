import {
  stage3SubmissionSchema,
  type Stage3Result,
} from '@bls/shared';
import { api } from '@/lib/api-client';

/** A Stage 3 packing line captured by the Packer flow. */
export interface PackingLine {
  itemTypeId: string;
  bagId: string | null;
  quantity: number;
}

/** A Missing flag captured by the Packer flow (reason + note + photo — Req 10.7). */
export interface PackingDiscrepancy {
  itemTypeId: string;
  bagId: string | null;
  kind: 'MISSING' | 'EXTRA' | 'UNKNOWN' | 'FOUND';
  quantity: number;
  note: string;
  photoMediaId: string;
}

/** Everything the Packer flow has captured for one lot, ready to submit. */
export interface PackingCaptured {
  lotId: string;
  idempotencyKey: string;
  baseVersion: number;
  recordedAt: string;
  lines: PackingLine[];
  discrepancies: PackingDiscrepancy[];
  defects: {
    itemTypeId: string;
    bagId: string | null;
    kind: string;
    note?: string;
    photoMediaId: string;
  }[];
}

/** Pluggable submit function so the flow is testable without real network I/O. */
export type SubmitPacking = (captured: PackingCaptured) => Promise<Stage3Result>;

/**
 * Default Stage 3 submit (Req 10.*): validate the assembled payload against the
 * shared Stage 3 schema (so web and API agree on the wire shape), then POST it
 * to `/lots/:id/stage3` with the captured `Idempotency-Key` so a retry/replay
 * dedupes (Req 16.3) and a fresh key supersedes the prior count (Req 12.6).
 */
export const defaultSubmitPacking: SubmitPacking = async (captured) => {
  const submission = stage3SubmissionSchema.parse({
    idempotencyKey: captured.idempotencyKey,
    baseVersion: captured.baseVersion,
    recordedAt: captured.recordedAt,
    lines: captured.lines,
    discrepancies: captured.discrepancies,
    defects: captured.defects,
  });

  return api.post<Stage3Result>(`/lots/${captured.lotId}/stage3`, submission, {
    idempotencyKey: captured.idempotencyKey,
  });
};
