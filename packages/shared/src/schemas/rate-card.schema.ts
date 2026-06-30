import { z } from 'zod';
import { uuid } from './common';
import { isValidPaise } from '../money';

/**
 * Rate card schemas (Requirement 23). Shared between the API (DTO validation)
 * and the web app (form resolvers) so validation never drifts.
 *
 * IMPORTANT SCOPE NOTE (Req 23.1): billing, invoicing, and GST billing are
 * explicitly OUT OF SCOPE for this build. These schemas only describe the
 * persistence of rate-card pricing data captured "for future use" (Req 23.2) —
 * NO invoice is ever generated from them.
 *
 * Money is stored on the server as integer paise (`BigInt` in the DB). It is
 * serialized across the wire as a JavaScript safe-integer number of paise, per
 * the `@bls/shared` money helpers (1 INR = 100 paise). Callers format to INR via
 * `formatInr(...)`. Using a safe-integer number (rather than an unbounded
 * BigInt) keeps the payload JSON-safe; `isValidPaise` rejects unsafe values.
 */

/** A non-negative, JSON-safe integer paise amount (per the money helpers). */
export const pricePaise = z
  .number()
  .int()
  .min(0)
  .refine(isValidPaise, { message: 'pricePaise must be a safe non-negative integer' });

/**
 * A single rate-card entry to upsert for a client: the catalog item type and
 * its per-item price in paise (Req 23.2). Stored only — never invoiced.
 */
export const upsertRateCardEntrySchema = z.object({
  itemTypeId: uuid,
  pricePaise,
});
export type UpsertRateCardEntry = z.infer<typeof upsertRateCardEntrySchema>;

/**
 * Upsert (replace) one or more per-client rate-card entries (Req 23.2). Each
 * entry is keyed by `itemTypeId` within the client; re-submitting an item type
 * updates its stored price rather than creating a duplicate.
 */
export const upsertRateCardsSchema = z.object({
  rateCards: z.array(upsertRateCardEntrySchema).min(1),
});
export type UpsertRateCards = z.infer<typeof upsertRateCardsSchema>;

/**
 * A persisted rate card as returned by the upsert/list endpoints (Req 23.2).
 * `pricePaise` is serialized as a safe-integer number of paise (see module note).
 */
export const rateCardSchema = z.object({
  id: uuid,
  clientId: uuid,
  itemTypeId: uuid,
  pricePaise,
});
export type RateCard = z.infer<typeof rateCardSchema>;
