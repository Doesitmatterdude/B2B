import { Role } from '@bls/shared';
import type { AuthUser } from '@/stores/auth.store';

/** The subset of access-JWT claims the web app reads to drive role routing. */
interface AccessClaims {
  sub: string;
  role: string;
  tenantId?: string;
  clientScope?: string[];
}

/** Base64url-decode a JWT segment into a UTF-8 string. */
function decodeSegment(segment: string): string {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(
    base64.length + ((4 - (base64.length % 4)) % 4),
    '=',
  );
  if (typeof atob === 'function') {
    return decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
        .join(''),
    );
  }
  return Buffer.from(padded, 'base64').toString('utf-8');
}

/**
 * Decode (NOT verify) an access token's claims. The server is the sole
 * authority on token validity; the client only reads the already-issued claims
 * to know which role-aware shell to render. A tampered token simply fails at
 * the API. Returns null when the token cannot be parsed.
 */
export function decodeAccessClaims(token: string): AccessClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(decodeSegment(parts[1])) as AccessClaims;
    if (!payload || typeof payload.sub !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}

/** Build the routing principal from an access token, or null if unreadable. */
export function userFromAccessToken(token: string): AuthUser | null {
  const claims = decodeAccessClaims(token);
  if (!claims) return null;
  const parsedRole = Role.safeParse(claims.role);
  if (!parsedRole.success) return null;
  return {
    id: claims.sub,
    role: parsedRole.data,
    displayName: claims.sub,
  };
}
