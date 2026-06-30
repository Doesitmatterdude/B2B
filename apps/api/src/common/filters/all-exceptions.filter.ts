import { randomUUID } from 'node:crypto';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  AppException,
  ERROR_STATUS,
  isErrorCode,
  statusForCode,
  type ErrorCode,
} from '../errors/error-codes';

/** RFC 7807 problem document shape returned on every error. */
interface ProblemDocument {
  type: string;
  title: string;
  status: number;
  code: ErrorCode | string;
  detail: string;
  instance: string;
  traceId: string;
  errors?: Record<string, string[]>;
}

/** Default code for a bare HTTP status when no stable code is present. */
function fallbackCodeForStatus(status: number): string {
  switch (status) {
    case HttpStatus.UNAUTHORIZED:
      return 'TOKEN_INVALID';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN_ROLE';
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return 'VALIDATION_FAILED';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.BAD_REQUEST:
      return 'VALIDATION_FAILED';
    default:
      return status >= 500 ? 'INTERNAL' : 'HTTP_ERROR';
  }
}

/** Convert a ZodError into per-field error messages. */
function zodFieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length ? issue.path.join('.') : '(root)';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/** Human-readable titles per code (kept terse; client localizes by `code`). */
const TITLES: Partial<Record<string, string>> = {
  AUTH_INVALID: 'Authentication failed',
  AUTH_LOCKED: 'Account temporarily locked',
  OTP_IP_THROTTLED: 'Too many OTP requests',
  REFRESH_REUSE_DETECTED: 'Refresh token reuse detected',
  TOKEN_INVALID: 'Invalid or expired token',
  CSRF_INVALID: 'Invalid CSRF token',
  FORBIDDEN_ROLE: 'Action not permitted for role',
  NO_TENANT_CONTEXT: 'No tenant context',
  CROSS_SCOPE: 'Out-of-scope access denied',
  VALIDATION_FAILED: 'Validation failed',
  WORKFLOW_VIOLATION: 'Workflow violation',
  DISCREPANCY_BLOCK: 'Lot blocked by unacknowledged discrepancy',
  INVALID_TRANSITION: 'Invalid status transition',
  SYNC_CONFLICT: 'Synchronization conflict',
  SYNC_VERSION_CONFLICT: 'Version conflict',
  RATE_LIMITED: 'Rate limit exceeded',
  INTERNAL: 'Internal server error',
};

/**
 * Global exception filter (design "Error Handling"). Maps every thrown
 * exception to an RFC 7807 `application/problem+json` document with a stable
 * `code` (from the design Error Handling table), a human `detail`, the request
 * `instance` path, and a `traceId` for correlation.
 *
 * Resolution order:
 *  1. {@link ZodError}        -> 422 VALIDATION_FAILED + per-field `errors`
 *  2. {@link AppException}    -> its declared code + derived status (+ errors)
 *  3. {@link HttpException}   -> if its message/payload is a known error code,
 *                               use it; otherwise fall back by HTTP status
 *                               (this captures existing throws like
 *                               `new ForbiddenException('NO_TENANT_CONTEXT')`)
 *  4. anything else           -> 500 INTERNAL (details never leaked)
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const problem = this.toProblem(exception, request);

    if (problem.status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} -> ${problem.status} ${problem.code} [${problem.traceId}]`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    } else {
      this.logger.warn(
        `${request.method} ${request.url} -> ${problem.status} ${problem.code} [${problem.traceId}]`,
      );
    }

    response
      .status(problem.status)
      .setHeader('Content-Type', 'application/problem+json')
      .json(problem);
  }

  private toProblem(exception: unknown, request: Request): ProblemDocument {
    const traceId = this.resolveTraceId(request);
    const instance = request.url ?? '';

    // 1. Zod validation error
    if (exception instanceof ZodError) {
      return this.build({
        status: ERROR_STATUS.VALIDATION_FAILED,
        code: 'VALIDATION_FAILED',
        detail: 'One or more fields are invalid.',
        instance,
        traceId,
        errors: zodFieldErrors(exception),
      });
    }

    // 2. AppException (carries its own stable code)
    if (exception instanceof AppException) {
      return this.build({
        status: exception.getStatus(),
        code: exception.code,
        detail: this.detailFromHttp(exception) ?? exception.code,
        instance,
        traceId,
        errors: exception.errors,
      });
    }

    // 3. Generic HttpException — recover a known code from its payload/message
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const recovered = this.recoverCode(payload);
      const code = recovered ?? fallbackCodeForStatus(status);
      return this.build({
        status: isErrorCode(code) ? statusForCode(code) : status,
        code,
        detail: this.detailFromHttp(exception) ?? code,
        instance,
        traceId,
        errors: this.recoverErrors(payload),
      });
    }

    // 4. Unknown — never leak internals
    return this.build({
      status: ERROR_STATUS.INTERNAL,
      code: 'INTERNAL',
      detail: 'An unexpected error occurred.',
      instance,
      traceId,
    });
  }

  /** Extract a known error code from an HttpException response payload. */
  private recoverCode(payload: unknown): string | undefined {
    if (typeof payload === 'string') {
      return isErrorCode(payload) ? payload : undefined;
    }
    if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      if (isErrorCode(obj.code)) return obj.code as string;
      // Nest puts the thrown string under `message`.
      if (isErrorCode(obj.message)) return obj.message as string;
    }
    return undefined;
  }

  /** Extract per-field errors from an HttpException payload, when present. */
  private recoverErrors(payload: unknown): Record<string, string[]> | undefined {
    if (payload && typeof payload === 'object') {
      const errors = (payload as Record<string, unknown>).errors;
      if (errors && typeof errors === 'object') {
        return errors as Record<string, string[]>;
      }
    }
    return undefined;
  }

  /** Best-effort human detail from an HttpException. */
  private detailFromHttp(exception: HttpException): string | undefined {
    const payload = exception.getResponse();
    if (typeof payload === 'string') {
      return isErrorCode(payload) ? undefined : payload;
    }
    if (payload && typeof payload === 'object') {
      const message = (payload as Record<string, unknown>).message;
      if (typeof message === 'string' && !isErrorCode(message)) return message;
      if (Array.isArray(message)) return message.join('; ');
    }
    return undefined;
  }

  /** Use an inbound trace header when present, else mint a new id. */
  private resolveTraceId(request: Request): string {
    const header =
      (request.headers['x-trace-id'] as string | undefined) ??
      (request.headers['x-request-id'] as string | undefined);
    return header && header.length > 0 ? header : randomUUID();
  }

  private build(
    p: Omit<ProblemDocument, 'type' | 'title'> &
      Partial<Pick<ProblemDocument, 'type' | 'title'>>,
  ): ProblemDocument {
    return {
      type: p.type ?? `urn:bls:error:${p.code}`,
      title: p.title ?? TITLES[p.code] ?? String(p.code),
      status: p.status,
      code: p.code,
      detail: p.detail,
      instance: p.instance,
      traceId: p.traceId,
      ...(p.errors ? { errors: p.errors } : {}),
    };
  }
}
