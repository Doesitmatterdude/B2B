/**
 * Money helpers (Requirement 24.3).
 *
 * All monetary values are STORED as integer paise (1 INR = 100 paise) to avoid
 * floating-point rounding errors, and DISPLAYED as Indian Rupees. These helpers
 * are the single source of truth for paise <-> INR conversion, shared by the API
 * and the web app.
 *
 * Round-trip guarantee (Property 29): for any integer paise value,
 * `parseInr(formatInr(paise))` returns the original paise.
 */

/** Number of paise in one rupee. */
export const PAISE_PER_RUPEE = 100;

/** A monetary amount expressed in integer paise. */
export type Paise = number;

/** True if `value` is a safe, non-negative integer number of paise. */
export function isValidPaise(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** Convert a rupee amount (possibly fractional) to integer paise. */
export function rupeesToPaise(rupees: number): Paise {
  return Math.round(rupees * PAISE_PER_RUPEE);
}

/** Convert integer paise to a (possibly fractional) rupee number. */
export function paiseToRupees(paise: Paise): number {
  return paise / PAISE_PER_RUPEE;
}

/**
 * Format integer paise as an INR currency string.
 *
 * @param paise integer paise
 * @param opts.symbol whether to prefix the rupee symbol (default true)
 * @param opts.grouping whether to apply the Indian digit-grouping (default true)
 */
export function formatInr(
  paise: Paise,
  opts: { symbol?: boolean; grouping?: boolean } = {},
): string {
  const { symbol = true, grouping = true } = opts;
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.trunc(abs / PAISE_PER_RUPEE);
  const remainder = abs % PAISE_PER_RUPEE;

  const rupeeStr = grouping
    ? groupIndian(rupees)
    : String(rupees);
  const paiseStr = remainder.toString().padStart(2, '0');

  const core = `${rupeeStr}.${paiseStr}`;
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${core}`;
}

/**
 * Parse an INR currency string (as produced by {@link formatInr}) back to
 * integer paise. Tolerant of the rupee symbol, commas, and surrounding spaces.
 */
export function parseInr(value: string): Paise {
  const cleaned = value.replace(/[₹,\s]/g, '');
  const negative = cleaned.startsWith('-');
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    throw new Error(`Cannot parse INR value: "${value}"`);
  }
  const paise = Math.round(Math.abs(num) * PAISE_PER_RUPEE);
  return negative ? -paise : paise;
}

/** Apply Indian digit grouping (e.g. 1234567 -> "12,34,567"). */
function groupIndian(n: number): string {
  const s = String(n);
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}
