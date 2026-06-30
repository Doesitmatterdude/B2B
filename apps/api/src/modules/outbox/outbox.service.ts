import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/** Shape of an alert/notification to durably record for async delivery. */
export interface OutboxMessage {
  /** Operator Tenant id — Outbox is a tenant-scoped table (RLS). */
  tenantId: string;
  /** Message type, e.g. DISCREPANCY_ALERT | SHORTFALL_ALERT | NOTIFICATION. */
  type: string;
  /** Arbitrary JSON payload delivered to the queue processor. */
  payload: Prisma.InputJsonValue;
  /** Earliest time the relay may pick this up (defaults to now). */
  availableAt?: Date;
}

/**
 * Transactional Outbox writer (design "Reliable Asynchronous Processing" >
 * Transactional Outbox).
 *
 * {@link write} inserts a single `Outbox` row with `status = PENDING` using the
 * SAME Prisma transaction client as the domain change. The caller obtains that
 * `tx` from {@link ContextService.runInContext}, so the insert is both
 * tenant-isolated by RLS and atomic with the domain write: the alert row commits
 * if and only if the domain change commits, and neither is ever orphaned
 * (Req 25.1, Property 25).
 *
 * IMPORTANT: callers MUST pass the `Prisma.TransactionClient` of the in-flight
 * domain transaction — never the base PrismaService — otherwise atomicity is
 * lost.
 */
@Injectable()
export class OutboxService {
  /**
   * Insert one PENDING Outbox row inside the caller's transaction. Returns the
   * created row id so the caller/tests can correlate delivery.
   */
  async write(
    tx: Prisma.TransactionClient,
    message: OutboxMessage,
  ): Promise<string> {
    const row = await tx.outbox.create({
      data: {
        tenantId: message.tenantId,
        type: message.type,
        payload: message.payload,
        status: 'PENDING',
        attempts: 0,
        ...(message.availableAt ? { availableAt: message.availableAt } : {}),
      },
      select: { id: true },
    });
    return row.id;
  }
}
