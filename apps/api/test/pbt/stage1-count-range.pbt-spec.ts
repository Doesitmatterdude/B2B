import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { AppException } from '../../src/common/errors/error-codes';
import { buildStage1Service, deliveryBoyPrincipal } from './stage1-mem';

// Feature: bucato-laundry-service, Property 7: Per-item count range validation —
// For any per-item count value, the Stage 1 submission is accepted if and only
// if the value is an integer in the range 0..9,999 inclusive; otherwise the
// submission is rejected, the invalid field is identified, and all other entered
// values are retained.
// Validates: Requirements 8.8

/** A definitely-valid per-item count: integer in 0..9,999. */
const validQtyArb = fc.integer({ min: 0, max: 9_999 });

/**
 * A definitely-invalid per-item count: negative, above the 9,999 cap, or a
 * finite non-integer (built as `int + 0.5` so it is never accidentally whole).
 */
const invalidQtyArb = fc.oneof(
  fc.integer({ min: -10_000, max: -1 }),
  fc.integer({ min: 10_000, max: 100_000 }),
  fc.integer({ min: 0, max: 9_998 }).map((n) => n + 0.5),
);

const lineSpecArb = fc.record({
  valid: fc.boolean(),
  validQty: validQtyArb,
  invalidQty: invalidQtyArb,
});

const submissionArb = fc.array(lineSpecArb, { minLength: 1, maxLength: 8 });

describe('Property 7: per-item count range validation', () => {
  it('accepts iff every per-item count is an integer 0..9,999; else rejects and flags the invalid field', async () => {
    await fc.assert(
      fc.asyncProperty(submissionArb, async (specs) => {
        const { service, db } = buildStage1Service();
        const tenantId = randomUUID();
        const clientId = db.seedClient(tenantId, 'SCHOOL');

        const lines = specs.map((spec) => ({
          itemTypeId: randomUUID(),
          bagId: null,
          quantity: spec.valid ? spec.validQty : spec.invalidQty,
        }));
        const allValid = specs.every((s) => s.valid);

        const submission = {
          clientId,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          gps: { lat: 12.97, lng: 77.59 },
          signatureMediaId: randomUUID(),
          lines,
        };
        const principal = deliveryBoyPrincipal(tenantId, clientId);

        if (allValid) {
          const result = await service.submit(principal, submission);
          expect(result.status).toBe('COLLECTED');
          expect(result.grandTotal).toBe(
            lines.reduce((s, l) => s + l.quantity, 0),
          );
          expect(db.lots).toHaveLength(1);
          return;
        }

        // At least one invalid value: the whole submission is rejected with a
        // VALIDATION_FAILED error that flags EXACTLY the invalid fields, and
        // nothing is persisted (the entered values are retained client-side).
        let thrown: unknown;
        try {
          await service.submit(principal, submission);
        } catch (err) {
          thrown = err;
        }
        expect(thrown).toBeInstanceOf(AppException);
        const appErr = thrown as AppException;
        expect(appErr.code).toBe('VALIDATION_FAILED');

        const flagged = appErr.errors ?? {};
        specs.forEach((spec, i) => {
          const key = `lines.${i}.quantity`;
          if (spec.valid) {
            expect(flagged[key]).toBeUndefined();
          } else {
            expect(flagged[key]).toBeDefined();
          }
        });

        // No partial persistence — no lot/count/signature rows were written.
        expect(db.lots).toHaveLength(0);
        expect(db.lotItems).toHaveLength(0);
        expect(db.countEntries).toHaveLength(0);
        expect(db.signatures).toHaveLength(0);
      }),
      { numRuns: 200 },
    );
  });
});
