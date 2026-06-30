import { describe, expect, it } from 'vitest';
import { buildGoogleMapsNavUrl, buildTelHref } from './maps';

describe('buildGoogleMapsNavUrl', () => {
  it('builds a Maps URLs API navigation link from an address string', () => {
    const url = buildGoogleMapsNavUrl('12 MG Road, Bengaluru');
    expect(url).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=12%20MG%20Road%2C%20Bengaluru',
    );
  });

  it('encodes a lat/lng GeoPoint as the destination', () => {
    const url = buildGoogleMapsNavUrl({ lat: 12.9716, lng: 77.5946 });
    expect(url).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=12.9716%2C77.5946',
    );
  });

  it('trims surrounding whitespace before encoding', () => {
    const url = buildGoogleMapsNavUrl('  Hotel Sunshine  ');
    expect(url).toContain('destination=Hotel%20Sunshine');
    expect(url).not.toContain('%20%20');
  });
});

describe('buildTelHref', () => {
  it('preserves a leading + and strips formatting characters', () => {
    expect(buildTelHref('+91 (98765) 43210')).toBe('tel:+919876543210');
  });

  it('builds a plain tel: href when there is no country prefix', () => {
    expect(buildTelHref('98765-43210')).toBe('tel:9876543210');
  });

  it('returns null when there is no dialable number', () => {
    expect(buildTelHref(null)).toBeNull();
    expect(buildTelHref(undefined)).toBeNull();
    expect(buildTelHref('   ')).toBeNull();
  });
});
