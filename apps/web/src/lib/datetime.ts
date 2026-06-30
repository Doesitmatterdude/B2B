/**
 * Re-export the shared date/time helpers so the web app renders all timestamps
 * from UTC into Asia/Kolkata via one source of truth (`@bls/shared`, Req 24.1).
 */
export {
  DISPLAY_TIMEZONE,
  formatInKolkata,
  nowUtcIso,
  toUtcIso,
} from '@bls/shared';
