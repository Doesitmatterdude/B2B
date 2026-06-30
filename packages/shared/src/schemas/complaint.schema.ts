import { z } from 'zod';
import { ComplaintType, ComplaintStatus } from '../enums';
import { uuid } from './common';

/**
 * Complaint schemas (Requirement 15). Stub skeleton for M0; lifecycle lands in
 * M4 (task 22.2).
 */

/** Log a complaint on behalf of a client (Requirement 15.1). */
export const createComplaintSchema = z.object({
  clientId: uuid,
  type: ComplaintType,
  detail: z.string().max(2000).optional(),
});
export type CreateComplaint = z.infer<typeof createComplaintSchema>;

/** Change a complaint status (Requirement 15.2, 15.3). */
export const complaintStatusChangeSchema = z.object({
  status: ComplaintStatus,
});
export type ComplaintStatusChange = z.infer<
  typeof complaintStatusChangeSchema
>;
