import { ClientType } from './enums';

/**
 * Calendar color coding by Client_Type (Requirement 5.2).
 *
 * The weekly master calendar and the daily route view color-code each entry by
 * the client's type. This mapping is the SINGLE source of truth shared between
 * the API (which stamps the `color` on each schedule entry it returns) and the
 * web app (which renders the calendar), so the two never drift:
 *
 *   Hotel           -> Amber
 *   Hostel          -> Teal
 *   School          -> Blue
 *   PG              -> Green
 *   Coaching Center -> Orange
 */
export const CLIENT_TYPE_COLOR: Readonly<Record<ClientType, string>> = {
  HOTEL: 'Amber',
  HOSTEL: 'Teal',
  SCHOOL: 'Blue',
  PG: 'Green',
  COACHING_CENTER: 'Orange',
};

/** The calendar color name for a Client_Type (Requirement 5.2). */
export function colorForClientType(clientType: ClientType): string {
  return CLIENT_TYPE_COLOR[clientType];
}
