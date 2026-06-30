import { z } from 'zod';
import { ComplaintType, ComplaintStatus } from '../enums';
import { uuid } from './common';

/**
 * Complaint schemas (Requirement 15). Shared by the API (DTO validation) and the
 * web admin portal (form resolvers + list rendering).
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

/** A persisted Complaint as returned to the Admin portal (Req 15.1, 15.3). */
export const complaintSchema = z.object({
  id: uuid,
  clientId: uuid,
  type: ComplaintType,
  status: ComplaintStatus,
  detail: z.string().nullable(),
  actingAdminId: uuid.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Complaint = z.infer<typeof complaintSchema>;
