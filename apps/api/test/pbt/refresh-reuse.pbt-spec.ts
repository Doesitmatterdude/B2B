import fc from 'fast-check';
import { JwtService } from '@nestjs/jwt';
import {
  REFRESH_REUSE_DETECTED,
  TokenService,
} from '../../src/modules/auth/token.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { InMemoryAuthCacheStore, fakeConfigService } from '../support/auth-fakes';

// Feature: bucato-laundry-service, Property 22: Refresh-token rotation and reuse
// detection — For any sequence of refresh operations, each successful refresh
// issues a new refresh token and invalidates the presented token (one-time-use
// rotation); and for any refresh token that has already been rotated out,
// presenting it again is rejected and every refresh token in that token's
// family is revoked.
// Validates: Requirements 1.11, 1.12

const principal: AuthPrincipal = {
  userId: 'u1',
  tenantId: 't1',
  role: 'DELIVERY_BOY',
  clientScope: ['c1'],
};

function newService(): TokenService {
  return new TokenService(
    new JwtService({}),
    fakeConfigService(),
    new InMemoryAuthCacheStore(),
  );
}

async function expectRejection(
  fn: () => Promise<unknown>,
  code?: string,
): Promise<void> {
  await expect(fn()).rejects.toMatchObject(
    code ? { message: code } : {},
  );
}

describe('Property 22: refresh-token rotation and reuse detection', () => {
  it('rotates one-time-use and revokes the family on reuse of a rotated-out token', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 1_000 }),
        async (rotations, seed) => {
          const tokens = newService();
          const chain: string[] = [];

          const first = await tokens.issue(principal);
          chain.push(first.refreshToken);

          // Each successful rotation issues a NEW refresh token and invalidates
          // the presented one (one-time-use).
          for (let i = 0; i < rotations; i++) {
            const res = await tokens.rotate(chain[i]);
            expect(res.refreshToken).not.toBe(chain[i]);
            expect(res.accessToken.length).toBeGreaterThan(0);
            chain.push(res.refreshToken);
          }

          // Pick any rotated-out token (index < rotations) and replay it.
          const j = seed % rotations; // 0..rotations-1
          await expectRejection(
            () => tokens.rotate(chain[j]),
            REFRESH_REUSE_DETECTED,
          );

          // Reuse revoked the WHOLE family: even the latest (current) token,
          // which was valid moments ago, is now rejected.
          await expectRejection(() => tokens.rotate(chain[rotations]));
        },
      ),
      { numRuns: 200 },
    );
  });
});
