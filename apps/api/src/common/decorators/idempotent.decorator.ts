import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Canonical header carrying a client-generated idempotency key (design API). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/**
 * `@Idempotent()` — inject the client-supplied `Idempotency-Key` request header
 * value into a handler parameter (design "API Design": all mutating endpoints
 * accept an `Idempotency-Key` header where relevant; offline-safe count/sync
 * submissions dedupe by it — Req 8.9, 16.3).
 *
 * Returns the header value, or `undefined` when absent. Header lookup is
 * case-insensitive (Express lowercases header names).
 */
export const Idempotent = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const raw = request.headers[IDEMPOTENCY_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value && value.length > 0 ? value : undefined;
  },
);
