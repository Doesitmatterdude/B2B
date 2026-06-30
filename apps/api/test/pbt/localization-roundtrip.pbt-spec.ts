import fc from 'fast-check';
import {
  formatInr,
  kolkataWallClockToUtc,
  parseInr,
  toKolkataWallClock,
} from '@bls/shared';

// Feature: bucato-laundry-service, Property 29: Localization round-trips —
// For any UTC timestamp, converting to Asia/Kolkata for display and back yields
// the original instant; and for any monetary amount stored as integer paise,
// formatting to INR and parsing back yields the original paise value.
// Validates: Requirements 24.1, 24.2, 24.3

describe('Property 29: localization round-trips', () => {
  // ── Time: UTC -> Asia/Kolkata wall-clock -> UTC preserves the instant ──────
  //
  // The wall-clock decomposition resolves to whole seconds (Req 24.1 displays in
  // Asia/Kolkata; Req 24.2 stores UTC), so we generate instants at second
  // granularity. The range spans well beyond the operational window to exercise
  // the fixed +05:30 offset across many dates.
  it('UTC -> Asia/Kolkata -> UTC preserves the original instant', () => {
    fc.assert(
      fc.property(
        // Whole-second epoch values across ~1970..2100.
        fc.integer({ min: 0, max: 4_102_444_800 }),
        (epochSeconds) => {
          const instant = new Date(epochSeconds * 1_000);
          const wall = toKolkataWallClock(instant);
          const roundTripped = kolkataWallClockToUtc(wall);
          expect(roundTripped.getTime()).toBe(instant.getTime());
        },
      ),
      { numRuns: 200 },
    );
  });

  // ── Money: paise -> INR string -> paise preserves the value ────────────────
  //
  // For any non-negative integer paise value, formatting to an INR string and
  // parsing it back yields the original paise (Req 24.3). Both grouped and
  // ungrouped INR renderings must round-trip identically.
  //
  // The generator is bounded to <= 9_999_999_999_999 paise (~₹100 billion) —
  // far beyond any monetary value this B2B laundry domain represents (rate
  // cards, outstanding dues) — because the INR string passes through a base-10
  // float during parse; values approaching Number.MAX_SAFE_INTEGER (~9e15)
  // would exceed exact-integer precision, which is outside the realistic
  // monetary input space.
  it('paise -> INR -> paise preserves the value (grouped and ungrouped)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 9_999_999_999_999 }),
        fc.boolean(),
        fc.boolean(),
        (paise, symbol, grouping) => {
          const formatted = formatInr(paise, { symbol, grouping });
          expect(parseInr(formatted)).toBe(paise);
        },
      ),
      { numRuns: 200 },
    );
  });
});
