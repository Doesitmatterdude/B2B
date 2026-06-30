/**
 * Re-export the shared money helpers so the web app imports paise<->INR
 * conversion from a single source of truth (`@bls/shared`) and never re-derives
 * its own formatting (Req 24.3).
 */
export { formatInr, parseInr, paiseToRupees, rupeesToPaise } from '@bls/shared';
export type { Paise } from '@bls/shared';
