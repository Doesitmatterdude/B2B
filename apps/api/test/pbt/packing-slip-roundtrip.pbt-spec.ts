import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import {
  generatePackingSlip,
  parsePackingSlip,
  serializePackingSlip,
  type PackingSlipSourceLine,
} from '@bls/shared';

// Feature: bucato-laundry-service, Property 3: Packing-slip round-trip — For any
// Lot with recorded Stage 3 counts, parsing the generated packing slip back into
// structured data yields per-item quantities exactly equal to the Stage 3 counts
// used to generate the slip, and the slip includes every Lot_Item.
// Validates: Requirements 10A.1, 10A.2

/**
 * A source slip line: a lot item, a possibly-empty/awkward display name (full
 * Unicode, including delimiters/newlines the encoder must survive), an optional
 * bag, and a Stage 3 quantity.
 */
const lineArb = fc.record({
  itemTypeId: fc.constant(null).map(() => randomUUID()),
  itemTypeName: fc.fullUnicodeString({ minLength: 1, maxLength: 40 }),
  bagId: fc.option(fc.constant(null).map(() => randomUUID()), { nil: null }),
  stage3Quantity: fc.integer({ min: 0, max: 999_999 }),
});

describe('Property 3: packing-slip round-trip', () => {
  it('parse(serialize(generate(lot))) reproduces every item and its Stage 3 quantity', () => {
    fc.assert(
      fc.property(
        fc.record({
          lotId: fc.constant(null).map(() => randomUUID()),
          clientId: fc.constant(null).map(() => randomUUID()),
          lines: fc.array(lineArb, { minLength: 1, maxLength: 15 }),
        }),
        ({ lotId, clientId, lines }) => {
          const source: PackingSlipSourceLine[] = lines;

          const slip = generatePackingSlip({
            lotId,
            clientId,
            generatedAt: '2026-07-01T09:30:00.000Z',
            lines: source,
          });

          // Round-trip through the canonical printable text form.
          const parsed = parsePackingSlip(serializePackingSlip(slip));

          // Every Lot_Item is present, in order (Req 10A.1).
          expect(parsed.lines).toHaveLength(source.length);

          // Per-item quantities (and identity + name + bag) are exactly preserved
          // (Req 10A.2 — the round-trip property).
          parsed.lines.forEach((line, i) => {
            expect(line.itemTypeId).toBe(source[i].itemTypeId);
            expect(line.bagId).toBe(source[i].bagId ?? null);
            expect(line.stage3Quantity).toBe(source[i].stage3Quantity);
            expect(line.itemTypeName).toBe(source[i].itemTypeName);
          });

          // The metadata + computed total survive the round-trip too.
          expect(parsed.lotId).toBe(lotId);
          expect(parsed.clientId).toBe(clientId);
          expect(parsed.totalQuantity).toBe(
            source.reduce((sum, l) => sum + l.stage3Quantity, 0),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
