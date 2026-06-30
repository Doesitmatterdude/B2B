/**
 * In-process domain events (design "Reliable Asynchronous Processing" >
 * Components > In-process domain-event bus).
 *
 * Domain modules emit these events; handlers run SYNCHRONOUSLY within the same
 * request (and, where they perform writes, within the caller's
 * {@link ContextService.runInContext} transaction) to trigger reconciliation,
 * auto-investigation creation, and transactional-outbox writes. This is
 * in-process coordination only — the deployable remains a single modular
 * monolith, NOT a set of microservices (Req 25.1).
 *
 * Each event name is a dotted string used as the EventEmitter2 topic. Keep the
 * names and payload shapes in one place so emitters and handlers cannot drift.
 */

/** Canonical event-name constants (EventEmitter2 topics). */
export const DomainEventName = {
  /** Stage 3 (packing) counts have been recorded for a lot. */
  STAGE3_RECORDED: 'stage3.recorded',
  /** A lot's net shortfall exceeded the configured Shortfall_Threshold. */
  SHORTFALL_DETECTED: 'shortfall.detected',
  /** A discrepancy was recorded against a lot/item (Req 12.3). */
  DISCREPANCY_RECORDED: 'discrepancy.recorded',
} as const;

export type DomainEventName =
  (typeof DomainEventName)[keyof typeof DomainEventName];

/**
 * Fields carried by every domain event so handlers can resolve tenant/client
 * scope and write tenant-isolated Outbox rows without re-deriving context.
 */
export interface DomainEventBase {
  /** Operator Tenant id (always present — Outbox writes are tenant-scoped). */
  readonly tenantId: string;
  /** Client Scope id of the affected lot (client-owned domain change). */
  readonly clientId: string;
  /** UTC instant the originating domain change occurred. */
  readonly occurredAt: Date;
}

/** Emitted after Stage 3 packing counts are persisted for a lot. */
export class Stage3RecordedEvent implements DomainEventBase {
  // NOTE: use `eventName` (NOT `name`) — a static `name` would shadow the
  // non-writable `Function.name`, throwing a TypeError when this class is
  // evaluated. `eventName` is the EventEmitter2 topic for this event.
  static readonly eventName = DomainEventName.STAGE3_RECORDED;

  constructor(
    readonly tenantId: string,
    readonly clientId: string,
    readonly lotId: string,
    /** Net shortfall computed at packing time (max(s1 - s3, 0)). */
    readonly netShortfall: number,
    readonly occurredAt: Date = new Date(),
  ) {}
}

/**
 * Emitted when a lot's net shortfall exceeds the configured Shortfall_Threshold.
 * Drives creation of exactly one Investigation and an Admin_Alert outbox write.
 */
export class ShortfallDetectedEvent implements DomainEventBase {
  static readonly eventName = DomainEventName.SHORTFALL_DETECTED;

  constructor(
    readonly tenantId: string,
    readonly clientId: string,
    readonly lotId: string,
    readonly netShortfall: number,
    readonly threshold: number,
    readonly occurredAt: Date = new Date(),
  ) {}
}

/** Emitted when a discrepancy is recorded; triggers an Admin_Alert (Req 12.3). */
export class DiscrepancyRecordedEvent implements DomainEventBase {
  static readonly eventName = DomainEventName.DISCREPANCY_RECORDED;

  constructor(
    readonly tenantId: string,
    readonly clientId: string,
    readonly lotId: string,
    readonly discrepancyId: string,
    /** Missing | Extra | Unknown | Found (DiscrepancyKind). */
    readonly kind: string,
    readonly occurredAt: Date = new Date(),
  ) {}
}

/** Union of all domain events for exhaustive handler typing. */
export type DomainEvent =
  | Stage3RecordedEvent
  | ShortfallDetectedEvent
  | DiscrepancyRecordedEvent;
