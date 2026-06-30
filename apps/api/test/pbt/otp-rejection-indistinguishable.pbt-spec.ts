import fc from 'fast-check';
import { HttpException } from '@nestjs/common';
import { normalizePhone } from '@bls/shared';
import { OtpService } from '../../src/modules/auth/otp.service';
import {
  CapturingOtpChannel,
  FakeUserLookup,
  InMemoryAuthCacheStore,
  fakeConfigService,
} from '../support/auth-fakes';

// Feature: bucato-laundry-service, Property 21: Indistinguishable OTP rejection —
// For any rejected OTP login attempt, whether the cause is expiry or mismatch,
// the returned authentication error is identical and discloses neither
// condition.
// Validates: Requirements 1.4

const phoneArb = fc
  .tuple(
    fc.boolean(),
    fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 7, maxLength: 15 }),
  )
  .map(([plus, digits]) => (plus ? '+' : '') + digits.join(''));

const codeArb = fc.stringMatching(/^\d{6}$/);

function build(): {
  otp: OtpService;
  store: InMemoryAuthCacheStore;
  users: FakeUserLookup;
  wa: CapturingOtpChannel;
} {
  const store = new InMemoryAuthCacheStore();
  const users = new FakeUserLookup();
  const wa = new CapturingOtpChannel('WHATSAPP');
  const otp = new OtpService(
    fakeConfigService(),
    store,
    users,
    wa,
    new CapturingOtpChannel('SMS'),
  );
  return { otp, store, users, wa };
}

interface Captured {
  ctor: string;
  message: string;
  status: number;
  response: unknown;
}

async function capture(fn: () => Promise<unknown>): Promise<Captured> {
  try {
    await fn();
    throw new Error('expected rejection but verify resolved');
  } catch (err) {
    const e = err as HttpException;
    return {
      ctor: e.constructor.name,
      message: e.message,
      status: e instanceof HttpException ? e.getStatus() : -1,
      response: e instanceof HttpException ? e.getResponse() : undefined,
    };
  }
}

describe('Property 21: indistinguishable OTP rejection', () => {
  it('returns an identical error for expired vs mismatched OTPs', async () => {
    await fc.assert(
      fc.asyncProperty(phoneArb, codeArb, async (phone, submitted) => {
        const normalized = normalizePhone(phone);

        // Case A — EXPIRED/absent: no code stored for the phone.
        const a = build();
        a.users.addWorker(normalized, {
          userId: 'w',
          tenantId: 't',
          role: 'TAGGER',
          clientScope: ['c'],
        });
        const errExpired = await capture(() => a.otp.verify(phone, submitted));

        // Case B — MISMATCH: a real code is stored, a different one submitted.
        const b = build();
        b.users.addWorker(normalized, {
          userId: 'w',
          tenantId: 't',
          role: 'TAGGER',
          clientScope: ['c'],
        });
        await b.otp.request(phone, '203.0.113.7');
        const real = /\b(\d{6})\b/.exec(b.wa.last!.message)![1];
        const wrong = real === '000000' ? '111111' : '000000';
        const errMismatch = await capture(() => b.otp.verify(phone, wrong));

        // The two rejections are byte-for-byte indistinguishable.
        expect(errMismatch.ctor).toBe(errExpired.ctor);
        expect(errMismatch.message).toBe(errExpired.message);
        expect(errMismatch.status).toBe(errExpired.status);
        expect(errMismatch.response).toEqual(errExpired.response);
      }),
      { numRuns: 200 },
    );
  });
});
