import type { GeoPoint } from '@bls/shared';

/**
 * Build a Google Maps navigation (turn-by-turn) deep link to a destination
 * (Req 5.3 daily route view). Uses the documented Maps URLs API
 * `dir/?api=1&destination=` form, which opens the native Maps app on mobile and
 * the web map on desktop.
 *
 * A precise `{lat,lng}` `GeoPoint` is preferred when available (encoded as
 * `lat,lng`); otherwise the human address/place text is used as the
 * destination query. The destination is always URL-encoded.
 */
export function buildGoogleMapsNavUrl(destination: string | GeoPoint): string {
  const value =
    typeof destination === 'string'
      ? destination.trim()
      : `${destination.lat},${destination.lng}`;
  const encoded = encodeURIComponent(value);
  return `https://www.google.com/maps/dir/?api=1&destination=${encoded}`;
}

/**
 * Build a `tel:` href for tap-to-call. Strips spaces, dashes and parentheses
 * while preserving a leading `+`, matching the phone normalisation used
 * elsewhere. Returns null when there is no dialable number.
 */
export function buildTelHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d]/g, '');
  if (digits.length === 0) return null;
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}
