import type { ClientType, ScheduleEntry } from '@bls/shared';

/**
 * View model for a single client card on the delivery-boy today view (Req 5.3,
 * 8.1). Derived from a schedule entry, augmented with the optional contact /
 * location / outstanding-issue details a worker needs in the field. Address,
 * phone and pending-issue count are optional because the daily-route schedule
 * feed does not always carry them; the card degrades gracefully when absent.
 */
export interface TodayClientCard {
  clientId: string;
  name: string;
  clientType: ClientType;
  /** PICKUP or DELIVERY — which leg of the day this card represents. */
  kind: ScheduleEntry['kind'];
  /** Calendar color name for the client type (Req 5.2). */
  color: string;
  address?: string | null;
  contactPhone?: string | null;
  /** Count of unresolved issues for this client (drives the warning badge). */
  pendingIssues?: number;
}

/** The today view split into its two worklists (Req 5.3). */
export interface TodayRoute {
  date: string;
  isHoliday: boolean;
  pickups: TodayClientCard[];
  deliveries: TodayClientCard[];
}

/** Optional per-client field details merged into the schedule-derived cards. */
export interface ClientFieldDetails {
  address?: string | null;
  contactPhone?: string | null;
  pendingIssues?: number;
}

/**
 * Map a schedule entry into a today client card, merging any known per-client
 * field details (address/phone/pending issues). Pure and side-effect free so it
 * is unit-testable in isolation.
 */
export function toTodayClientCard(
  entry: ScheduleEntry,
  details: ClientFieldDetails = {},
): TodayClientCard {
  return {
    clientId: entry.clientId,
    name: entry.clientName,
    clientType: entry.clientType,
    kind: entry.kind,
    color: entry.color,
    address: details.address ?? null,
    contactPhone: details.contactPhone ?? null,
    pendingIssues: details.pendingIssues ?? 0,
  };
}
