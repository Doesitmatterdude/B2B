import fc from 'fast-check';
import { normalizePhone } from '@bls/shared';
import { OtpService } from '../../src/modules/auth/otp.service';
import {
  CapturingOtpChannel,
  FakeUserLookup,
  InMemoryAuthCacheStore,
  TEST_OTP,
  fakeConfigService,
} from '../support/auth-fakes';

// Feature: bucato-laundry-service, Property 20: OTP format and expiry —
// For any issued Worker OTP, the OTP is exactly six numeric digits and its
// expiry timestamp equals its issuance timestamp plus five minutes.
// Validates: Requirements 1.2

/** Arbitrary valid worker phone (7-15 digits, optional leading +). */
const phoneArb = fc
  .tuple(
    fc.boolean(),
    fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 7, maxLength: 15 }),
  )
  .map(([plus, digits]) => (plus ? '+' : '') + digits.join(''));

const ipArb = fc.ipV4();

describe('Property 20: OTP format and expiry', () => {
  it('issues a 6-digit numeric OTP whose expiry is issuance + 5 minutes', async () => {
    await fc.assert(
      fc.asyncProperty(phoneArb, ipArb, async (phone, ip) => {
        const store = new InMemoryAuthCacheStore();
        const fixedNow = 1_700_000_000_000;
        store.now = () => fixedNow;

        const users = new FakeUserLookup();
        const normalized = normalizePhone(phone);
        users.addWorker(normalized, {
          userId: 'w1',
          tenantId: 't1',
          role: 'DELIVERY_BOY',
          clientScope: ['c1'],
        });

        const whatsapp = new CapturingOtpChannel('WHATSAPP');
        const sms = new CapturingOtpChannel('SMS');
        const otp = new OtpService(
          fakeConfigService(),
          store,
          users,
          whatsapp,
          sms,
        );

        await otp.request(phone, ip);

        // The issued code reached a channel and is exactly six numeric digits.
        const message = whatsapp.last?.message ?? sms.last?.message;
        expect(message).toBeDefined();
        const match = /\b(\d{6})\b/.exec(message as string);
        expect(match).not.toBeNull();
        expect(/^\d{6}$/.test(match![1])).toBe(true);

        // Expiry == issuance + 5 minutes: the code key carries a 300s TTL.
        const codeKey = `otp:code:${normalized}`;
        expect(store.lastTtl(codeKey)).toBe(TEST_OTP.ttlSeconds);
        expect(TEST_OTP.ttlSeconds).toBe(5 * 60);
        expect(await store.ttl(codeKey)).toBe(5 * 60);
      }),
      { numRuns: 200 },
    );
  });

  it('generateCode always returns exactly six numeric digits', () => {
    const otp = new OtpService(
      fakeConfigService(),
      new InMemoryAuthCacheStore(),
      new FakeUserLookup(),
      new CapturingOtpChannel('WHATSAPP'),
      new CapturingOtpChannel('SMS'),
    );
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000 }), () => {
        expect(/^\d{6}$/.test(otp.generateCode())).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
