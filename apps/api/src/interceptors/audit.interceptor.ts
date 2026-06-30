import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable, throwError } from 'rxjs';
import { catchError, tap } from 'rxjs/operators';
import { AppException } from '../common/errors/error-codes';
import type { AuthPrincipal } from '../modules/auth/auth-user.lookup';
import { AuditService } from '../modules/audit/audit.service';
import { TenancyService } from '../modules/tenancy/tenancy.service';

/** HTTP methods that mutate state and therefore constitute a data modification. */
const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

/** Application error codes that represent a permission-denied outcome (Req 20.1). */
const PERMISSION_DENIED_CODES: ReadonlySet<string> = new Set([
  'FORBIDDEN_ROLE',
  'CROSS_SCOPE',
  'NO_TENANT_CONTEXT',
]);

/** Conservative UUID v4-ish check so we never write a non-UUID into entityId. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Audit interceptor (design "Request Lifecycle and Layering" → AuditInterceptor;
 * Req 20.1). Appends an append-only Audit_Log record for the auditable events
 * that flow through the request pipeline:
 *
 *  - **Data modification** — a successful mutating request (POST/PUT/PATCH/DELETE)
 *    by an authenticated principal is recorded as a `DATA_CHANGE`.
 *  - **Permission denied** — a request that fails with a permission error
 *    (`FORBIDDEN_ROLE`, `CROSS_SCOPE`, `NO_TENANT_CONTEXT`, or any 403) is
 *    recorded as a `PERMISSION_DENIED` event.
 *
 * Authentication events and the Lot backward override are recorded explicitly by
 * their services (the override appends atomically within its transaction). Audit
 * writes are best-effort and never block or fail the original request — a write
 * error is logged and swallowed so auditing can never change observable behavior.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditInterceptor.name);

  constructor(
    private readonly audit: AuditService,
    private readonly tenancy: TenancyService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const method = (request.method ?? 'GET').toUpperCase();
    const user = request.user as AuthPrincipal | undefined;
    const entity = context.getClass()?.name ?? 'Unknown';

    return next.handle().pipe(
      tap(() => {
        // A successful mutating request is a data modification (Req 20.1).
        if (user?.tenantId && MUTATING_METHODS.has(method)) {
          this.record(user, {
            action: 'DATA_CHANGE',
            entity,
            entityId: this.entityIdFrom(request),
            method,
            path: this.pathOf(request),
          });
        }
      }),
      catchError((error: unknown) => {
        // A permission-denied outcome is auditable regardless of method (Req 20.1).
        if (user?.tenantId && this.isPermissionDenied(error)) {
          this.record(user, {
            action: 'PERMISSION_DENIED',
            entity,
            entityId: this.entityIdFrom(request),
            method,
            path: this.pathOf(request),
          });
        }
        return throwError(() => error);
      }),
    );
  }

  /** Resolve the context and append, swallowing any error (best-effort audit). */
  private record(
    user: AuthPrincipal,
    detail: {
      action: 'DATA_CHANGE' | 'PERMISSION_DENIED';
      entity: string;
      entityId: string | null;
      method: string;
      path: string;
    },
  ): void {
    let ctx;
    try {
      ctx = this.tenancy.resolveContext(user);
    } catch {
      // Without a resolvable context we cannot scope the write; skip.
      return;
    }

    void this.audit
      .append(ctx, {
        actingUserId: user.userId,
        action: detail.action,
        entity: detail.entity,
        entityId: detail.entityId,
        metadata: { method: detail.method, path: detail.path },
      })
      .catch((err) => {
        this.logger.warn(
          `Failed to append audit record (${detail.action} ${detail.path}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
  }

  /** Is `error` a permission-denied outcome worth auditing? */
  private isPermissionDenied(error: unknown): boolean {
    if (error instanceof AppException) {
      return PERMISSION_DENIED_CODES.has(error.code) || error.getStatus() === 403;
    }
    if (
      error &&
      typeof error === 'object' &&
      typeof (error as { getStatus?: () => number }).getStatus === 'function'
    ) {
      return (error as { getStatus: () => number }).getStatus() === 403;
    }
    return false;
  }

  /** Extract a single affected-record id from the route params, if it is a UUID. */
  private entityIdFrom(request: Request): string | null {
    const id = (request.params as Record<string, string> | undefined)?.id;
    return id && UUID_RE.test(id) ? id : null;
  }

  /** Request path without the query string. */
  private pathOf(request: Request): string {
    const url = request.originalUrl ?? request.url ?? '';
    const q = url.indexOf('?');
    return q >= 0 ? url.slice(0, q) : url;
  }
}
