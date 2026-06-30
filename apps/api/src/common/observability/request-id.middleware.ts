import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runWithTraceContext } from './trace-context';

/** Header carrying the request/trace id (inbound and echoed outbound). */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Request-id middleware (task 30.5, observability).
 *
 * Establishes a request/trace id for every incoming request: it reuses an
 * inbound `x-request-id` (e.g. from Nginx / a load balancer) when present and
 * well-formed, otherwise mints a fresh UUID. The id is echoed back in the
 * response header and bound into the {@link runWithTraceContext} async context
 * so the structured logger can correlate every log line for the request.
 */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const inbound = req.headers[REQUEST_ID_HEADER];
    const candidate = Array.isArray(inbound) ? inbound[0] : inbound;
    const requestId =
      candidate && candidate.trim().length > 0 && candidate.length <= 200
        ? candidate.trim()
        : randomUUID();

    // Expose the id to the client and downstream services.
    res.setHeader(REQUEST_ID_HEADER, requestId);
    // Make it available on the request object for handlers/interceptors.
    (req as Request & { requestId?: string }).requestId = requestId;

    runWithTraceContext({ requestId }, () => next());
  }
}
