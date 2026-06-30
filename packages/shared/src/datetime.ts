/**
 * Date/time helpers (Requirements 24.1, 24.2).
 *
 * Convention: all timestamps are STORED in UTC and DISPLAYED in the Asia/Kolkata
 * timezone. These helpers centralize that conversion for the API and web app.
 *
 * Round-trip guarantee (Property 29): converting a UTC instant to its
 * Asia/Kolkata wall-clock representation and back yields the original instant.
 */

/** The display timezone for the Indian market. */
export const DISPLAY_TIMEZONE = 'Asia/Kolkata';

/** Asia/Kolkata is a fixed UTC+05:30 offset (no DST). */
export const KOLKATA_OFFSET_MINUTES = 5 * 60 + 30;

/** Return the current instant as a UTC ISO-8601 string. */
export function nowUtcIso(): string {
  return new Date().toISOString();
}

/**
 * Format a UTC instant for display in Asia/Kolkata.
 *
 * Uses `Intl.DateTimeFormat` with the IANA timezone so the conversion is correct
 * and locale-aware.
 */
export function formatInKolkata(
  instant: Date | string,
  opts: Intl.DateTimeFormatOptions = {},
): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: DISPLAY_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    ...opts,
  }).format(date);
}

/**
 * The Asia/Kolkata wall-clock components for a given UTC instant.
 */
export interface KolkataWallClock {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

/** Decompose a UTC instant into its Asia/Kolkata wall-clock parts. */
export function toKolkataWallClock(instant: Date | string): KolkataWallClock {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  // Shift the instant by the fixed +05:30 offset, then read UTC parts.
  const shifted = new Date(date.getTime() + KOLKATA_OFFSET_MINUTES * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

/**
 * Build a UTC `Date` from Asia/Kolkata wall-clock components.
 *
 * Inverse of {@link toKolkataWallClock}: subtracts the fixed +05:30 offset.
 */
export function kolkataWallClockToUtc(wall: KolkataWallClock): Date {
  const asIfUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  return new Date(asIfUtc - KOLKATA_OFFSET_MINUTES * 60_000);
}

/** Normalize any Date/ISO string to a UTC ISO-8601 string for storage. */
export function toUtcIso(instant: Date | string): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  return date.toISOString();
}

/** Weekday index (0 = Sunday .. 6 = Saturday) of an instant in Asia/Kolkata. */
export function kolkataWeekday(instant: Date | string): number {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  const shifted = new Date(date.getTime() + KOLKATA_OFFSET_MINUTES * 60_000);
  return shifted.getUTCDay();
}
