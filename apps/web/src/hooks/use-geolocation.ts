import { useCallback, useState } from 'react';
import type { GeoPoint } from '@bls/shared';

interface GeolocationState {
  position: GeoPoint | null;
  error: string | null;
  loading: boolean;
}

/**
 * Thin wrapper over the browser Geolocation API returning a `{lat,lng}`
 * `GeoPoint` (the shared shape captured at pickup/delivery, Req 8.3, 11.2).
 * Exposes an explicit `capture()` so the worker flows can request a fresh, high
 * accuracy fix at the moment a count is recorded rather than on mount.
 */
export function useGeolocation(): GeolocationState & {
  capture: () => Promise<GeoPoint>;
} {
  const [state, setState] = useState<GeolocationState>({
    position: null,
    error: null,
    loading: false,
  });

  const capture = useCallback(() => {
    return new Promise<GeoPoint>((resolve, reject) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        const message = 'Geolocation is not available on this device';
        setState({ position: null, error: message, loading: false });
        reject(new Error(message));
        return;
      }
      setState((s) => ({ ...s, loading: true, error: null }));
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const position: GeoPoint = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
          };
          setState({ position, error: null, loading: false });
          resolve(position);
        },
        (err) => {
          setState({ position: null, error: err.message, loading: false });
          reject(new Error(err.message));
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
      );
    });
  }, []);

  return { ...state, capture };
}
