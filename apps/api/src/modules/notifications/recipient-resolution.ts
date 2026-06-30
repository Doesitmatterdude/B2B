import { WORKER_ROLES, type Role } from '@bls/shared';

/**
 * Pure recipient-resolution core for internal notifications (Req 19.1, 19.2;
 * design "Notifications", Property 24).
 *
 * Internal notifications are delivered to **Admin and relevant Worker users
 * ONLY** and NEVER to a Client — Clients have no contact channel in the
 * notification path. Recipients are therefore resolved exclusively from `User`
 * records; this module isolates the selection rule so it can be exercised
 * directly by Property 24 with a generated mix of users, roles, and clients.
 */

/** The roles that may ever receive an internal notification (Admin + Workers). */
export const NOTIFIABLE_ROLES: readonly Role[] = ['ADMIN', ...WORKER_ROLES];

/** True iff `role` is one of the three field/plant Worker roles. */
export function isWorkerRole(role: string | undefined | null): boolean {
  return role != null && (WORKER_ROLES as string[]).includes(role);
}

/** True iff `role` may ever receive an internal notification. */
export function isNotifiableRole(role: string | undefined | null): boolean {
  return role === 'ADMIN' || isWorkerRole(role);
}

/**
 * A party considered during recipient resolution.
 *
 * - `party: 'USER'`   — an Admin/Worker `User` row (carries `role`).
 * - `party: 'CLIENT'` — a Client. Clients are modelled here ONLY so the
 *   selection rule (and Property 24) can prove they are always excluded; the
 *   production query never even loads them into the candidate set.
 */
export interface RecipientCandidate {
  id: string;
  party: 'USER' | 'CLIENT';
  /** Present for `USER` candidates. */
  role?: Role;
  /** Soft-deleted / deactivated parties are never notified. */
  isActive: boolean;
  /**
   * Whether the candidate is relevant to THIS alert. Admins are always relevant;
   * a Worker is relevant when associated with the alert's lot/client. Ignored for
   * non-notifiable parties.
   */
  relevant: boolean;
}

/**
 * Select the notification recipients from a candidate set.
 *
 * A candidate is selected if and only if it is an active `USER` whose role is
 * either Admin (always relevant) or a relevant Worker. Clients and any inactive
 * or irrelevant party are excluded. The result therefore contains only
 * Admin/Worker users and never a Client (Req 19.1, 19.2 — Property 24).
 */
export function selectRecipients(
  candidates: readonly RecipientCandidate[],
): RecipientCandidate[] {
  return candidates.filter((c) => {
    if (c.party !== 'USER' || !c.isActive) return false;
    if (c.role === 'ADMIN') return true;
    return isWorkerRole(c.role) && c.relevant;
  });
}
