import { useRef } from 'react';

/** Generate a v4-style UUID, preferring the platform `crypto.randomUUID`. */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Returns a stable Idempotency_Key (Req 8.9, 16.1) that persists for the
 * lifetime of the component instance, so re-renders and retries of the same
 * submission reuse one key and the server dedupes them to a single record. Call
 * `reset()` after a successful submit to begin a fresh logical operation.
 */
export function useIdempotencyKey(): { key: string; reset: () => void } {
  const ref = useRef<string>(newIdempotencyKey());
  return {
    key: ref.current,
    reset: () => {
      ref.current = newIdempotencyKey();
    },
  };
}
