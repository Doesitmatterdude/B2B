import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request trace context (task 30.5, observability).
 *
 * Carries a request/trace id through the async call graph using
 * `AsyncLocalStorage` so the structured JSON logger can stamp every log line
 * for a request with the same id — without threading the id through every
 * function signature.
 */
export interface TraceContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

/** Run `fn` with the given trace context bound for its entire async subtree. */
export function runWithTraceContext<T>(ctx: TraceContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** The current request/trace id, or `undefined` outside a request scope. */
export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
