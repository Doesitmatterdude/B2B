import { z } from 'zod';

/**
 * Canonical enums shared by the API (Prisma) and the web app (forms/UI).
 *
 * Each enum is declared as a Zod enum so it can be used directly in schema
 * validation, with a derived TypeScript union type exported alongside. Values
 * mirror the Prisma enums in `apps/api/prisma/schema.prisma`.
 */

export const Role = z.enum(['ADMIN', 'DELIVERY_BOY', 'TAGGER', 'PACKER']);
export type Role = z.infer<typeof Role>;

/** The three field/plant worker roles (everything except ADMIN). */
export const WORKER_ROLES: Role[] = ['DELIVERY_BOY', 'TAGGER', 'PACKER'];

export const ClientType = z.enum([
  'HOTEL',
  'HOSTEL',
  'PG',
  'COACHING_CENTER',
  'SCHOOL',
]);
export type ClientType = z.infer<typeof ClientType>;

/** Client types that may be assigned Bags (Requirement 7.1, 7.2). */
export const BAG_ELIGIBLE_CLIENT_TYPES: ClientType[] = ['HOSTEL', 'PG'];

export const LotStatus = z.enum([
  'COLLECTED',
  'TAGGED',
  'WASHED',
  'DRYING',
  'IRONED',
  'PACKED',
  'READY',
  'DELIVERED',
  'COMPLETED',
]);
export type LotStatus = z.infer<typeof LotStatus>;

/** Ordered nine-stage lot lifecycle (Requirement 13.1). */
export const LOT_STATUS_ORDER: LotStatus[] = [
  'COLLECTED',
  'TAGGED',
  'WASHED',
  'DRYING',
  'IRONED',
  'PACKED',
  'READY',
  'DELIVERED',
  'COMPLETED',
];

export const CountStage = z.enum([
  'STAGE_1',
  'STAGE_2',
  'STAGE_3',
  'STAGE_4',
]);
export type CountStage = z.infer<typeof CountStage>;

/** Ordered four-stage count workflow (Requirement 12.1). */
export const COUNT_STAGE_ORDER: CountStage[] = [
  'STAGE_1',
  'STAGE_2',
  'STAGE_3',
  'STAGE_4',
];

export const DiscrepancyKind = z.enum([
  'MISSING',
  'EXTRA',
  'UNKNOWN',
  'FOUND',
]);
export type DiscrepancyKind = z.infer<typeof DiscrepancyKind>;

export const DefectKind = z.enum([
  'STAINED',
  'TORN',
  'BURN',
  'BUTTON_MISSING',
]);
export type DefectKind = z.infer<typeof DefectKind>;

export const PendingKind = z.enum(['MISSING', 'DEFERRED']);
export type PendingKind = z.infer<typeof PendingKind>;

export const InvestigationStatus = z.enum([
  'OPEN',
  'INVESTIGATING',
  'RECOVERED',
  'COMPENSATION',
  'CLOSED',
]);
export type InvestigationStatus = z.infer<typeof InvestigationStatus>;

export const ComplaintType = z.enum([
  'MISSING_ITEM',
  'DAMAGE',
  'DELAY',
  'WRONG_COUNT',
  'QUALITY',
  'OTHER',
]);
export type ComplaintType = z.infer<typeof ComplaintType>;

export const ComplaintStatus = z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED']);
export type ComplaintStatus = z.infer<typeof ComplaintStatus>;

export const BagStatus = z.enum(['ACTIVE', 'INACTIVE']);
export type BagStatus = z.infer<typeof BagStatus>;

export const MediaKind = z.enum(['PHOTO', 'SIGNATURE']);
export type MediaKind = z.infer<typeof MediaKind>;

export const SyncState = z.enum([
  'PENDING',
  'APPLIED',
  'CONFLICT',
  'FAILED',
]);
export type SyncState = z.infer<typeof SyncState>;

export const OutboxStatus = z.enum([
  'PENDING',
  'PROCESSING',
  'DONE',
  'FAILED',
]);
export type OutboxStatus = z.infer<typeof OutboxStatus>;

/**
 * Auditable action categories recorded in the immutable Audit_Log (Req 20.1):
 * authentication events, permission-denied events, Lot backward overrides, and
 * data modifications. Mirrors the `action` values written to `AuditLog`.
 */
export const AuditAction = z.enum([
  'AUTH',
  'PERMISSION_DENIED',
  'OVERRIDE',
  'DATA_CHANGE',
]);
export type AuditAction = z.infer<typeof AuditAction>;

export const SettingKey = z.enum([
  'SHORTFALL_THRESHOLD',
  'OTP_IP_RATE_LIMIT',
  'MEDIA_MAX_BYTES',
  'SIGNED_URL_TTL_SECONDS',
]);
export type SettingKey = z.infer<typeof SettingKey>;
