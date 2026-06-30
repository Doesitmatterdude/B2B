import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Stable application error codes and their HTTP status mapping.
 *
 * This is the single source of truth for the design's "Error Handling" table.
 * The {@link AllExceptionsFilter} renders every failure as RFC 7807
 * `application/problem+json` carrying one of these `code`s, and the frontend
 * maps codes to localized messages and field-level form errors.
 *
 * Keep this map in sync with the design Error Handling table.
 */
export const ERROR_STATUS = {
  // ── Auth (Req 1) ────────────────────────────────────────────────────────────
  AUTH_INVALID: HttpStatus.UNAUTHORIZED, // 401 bad credentials / OTP (generic) — 1.4
  AUTH_LOCKED: 423 as HttpStatus, // 423 OTP per-phone lockout active — 1.9
  OTP_IP_THROTTLED: HttpStatus.TOO_MANY_REQUESTS, // 429 per-IP OTP rate limit — 1.14
  REFRESH_REUSE_DETECTED: HttpStatus.UNAUTHORIZED, // 401 rotated-out refresh reused — 1.12
  TOKEN_INVALID: HttpStatus.UNAUTHORIZED, // 401 expired/invalid access token — 1.6
  CSRF_INVALID: HttpStatus.FORBIDDEN, // 403 missing/mismatched CSRF token — 1.13

  // ── RBAC + tenancy (Req 2, 3) ────────────────────────────────────────────────
  FORBIDDEN_ROLE: HttpStatus.FORBIDDEN, // 403 RBAC denial — 2.2
  NO_TENANT_CONTEXT: HttpStatus.FORBIDDEN, // 403 missing tenant/client-scope ctx — 3.7
  CROSS_SCOPE: HttpStatus.FORBIDDEN, // 403 cross-tenant / out-of-client-scope — 3.5,3.8,3.9

  // ── Validation (Req 8.8, 9.3, 9.4, 10.8, 11.3, 21.3) ─────────────────────────
  VALIDATION_FAILED: HttpStatus.UNPROCESSABLE_ENTITY, // 422 Zod/range failures
  SIGNATURE_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY, // 422 missing signature — 8.4,11.3
  GPS_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY, // 422 missing GPS at delivery — 11.3
  MEDIA_TYPE_REJECTED: HttpStatus.UNPROCESSABLE_ENTITY, // 422 content type not allowed — 21.3
  MEDIA_TOO_LARGE: HttpStatus.UNPROCESSABLE_ENTITY, // 422 media size exceeds max — 21.3
  MEDIA_URL_EXPIRED: HttpStatus.FORBIDDEN, // 403 access via an expired signed URL — 21.4
  BAG_INACTIVE: HttpStatus.UNPROCESSABLE_ENTITY, // 422 count against inactive bag — 7.7
  BAG_NOT_ALLOWED: HttpStatus.UNPROCESSABLE_ENTITY, // 422 bag on non-Hostel/PG — 7.2

  // ── Workflow / lifecycle conflicts (Req 7.4, 12, 13, 14, 16) ─────────────────
  WORKFLOW_VIOLATION: HttpStatus.CONFLICT, // 409 stage out of order — 12.2
  DISCREPANCY_BLOCK: HttpStatus.CONFLICT, // 409 unacknowledged discrepancy — 12.4
  INVALID_TRANSITION: HttpStatus.CONFLICT, // 409 skip/illegal transition — 13.2,14.5
  TAG_NUMBER_DUPLICATE: HttpStatus.CONFLICT, // 409 duplicate bag tag number — 7.4
  SYNC_CONFLICT: HttpStatus.CONFLICT, // 409 offline entry conflicts server — 16.5
  SYNC_VERSION_CONFLICT: HttpStatus.CONFLICT, // 409 base version != server — 16.8

  // ── Rate limiting (Req 22.1) ─────────────────────────────────────────────────
  RATE_LIMITED: HttpStatus.TOO_MANY_REQUESTS, // 429 token bucket exhausted

  // ── Fallback ─────────────────────────────────────────────────────────────────
  INTERNAL: HttpStatus.INTERNAL_SERVER_ERROR, // 500 unexpected
} as const;

/** Union of all stable application error codes. */
export type ErrorCode = keyof typeof ERROR_STATUS;

/** Set of known codes for fast membership checks (used by the exception filter). */
export const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(
  Object.keys(ERROR_STATUS),
);

/** Type guard: is `value` one of the stable application error codes? */
export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN_ERROR_CODES.has(value);
}

/** Resolve the HTTP status for a code (defaults to 500 for unknown). */
export function statusForCode(code: string): number {
  return isErrorCode(code) ? ERROR_STATUS[code] : ERROR_STATUS.INTERNAL;
}

/**
 * Optional structured detail carried by an {@link AppException}: a human detail
 * message and/or per-field validation errors (preserved so the client can
 * re-render a form without discarding entered values — Req 8.8, 9.3, 11.3).
 */
export interface AppExceptionDetail {
  detail?: string;
  errors?: Record<string, string[]>;
}

/**
 * Application exception carrying a stable {@link ErrorCode}. The HTTP status is
 * derived from {@link ERROR_STATUS}, so domain/service code throws by code
 * (e.g. `throw new AppException('FORBIDDEN_ROLE')`) without hand-picking a
 * status. The {@link AllExceptionsFilter} renders it as problem+json.
 */
export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly errors?: Record<string, string[]>;

  constructor(code: ErrorCode, detail?: AppExceptionDetail) {
    super(
      {
        code,
        message: detail?.detail ?? code,
        ...(detail?.errors ? { errors: detail.errors } : {}),
      },
      statusForCode(code),
    );
    this.code = code;
    this.errors = detail?.errors;
  }
}
