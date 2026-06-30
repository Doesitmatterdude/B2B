import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  exceedsShortfallThreshold,
  reconcileLot,
  type LotReconciliation,
  type ReconcileItemInput,
} from '@bls/shared';
import { OutboxService } from '../outbox/outbox.service';
import { SettingsService } from '../settings/settings.service';

/** A lot item with its rolled-up Stage 1/2/3 counts, used to reconcile a lot. */
export interface ReconcileLotItem {
  itemTypeId: string;
  bagId: string | null;
  stage1Count: number;
  stage2Count: number | null;
  stage3Count: number | null;
}

/** Inputs to {@link ReconciliationService.ensureShortfallInvestigation}. */
export interface ShortfallInvestigationInput {
  tenantId: string;
  clientId: string;
  lotId: string;
  reconciliation: LotReconciliation;
  threshold: number;
}

/**
 * Three-way reconciliation service (Requirement 10.3-10.6; design "Stage-Interval
 * Attribution"). It owns the Stage 3 reconciliation math (delegated to the pure
 * `@bls/shared` {@link reconcileLot}) and the threshold-triggered auto-creation
 * of exactly one Investigation per lot, driven by the `ShortfallDetected` domain
 * event from {@link Stage3PackingService}.
 *
 * Every write here runs inside the CALLER's Stage 3 transaction (the `tx`
 * argument) so the Investigation and its Admin_Alert outbox row commit atomically
 * with the Stage 3 counts (Req 25.1) and are tenant/client-isolated by RLS.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    private readonly settings: SettingsService,
    private readonly outbox: OutboxService,
  ) {}

  /** Reconcile a lot's items into per-item + lot net shortfall + attribution. */
  reconcile(items: readonly ReconcileLotItem[]): LotReconciliation {
    const inputs: ReconcileItemInput[] = items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId,
      stage1: item.stage1Count,
      stage2: item.stage2Count,
      stage3: item.stage3Count,
    }));
    return reconcileLot(inputs);
  }

  /**
   * Resolve the effective `SHORTFALL_THRESHOLD` for a client inside an existing
   * transaction, applying the per-client override -> tenant default -> fallback
   * precedence (Req 10.6).
   */
  async resolveThreshold(
    tx: Prisma.TransactionClient,
    clientId: string,
  ): Promise<number> {
    const resolved = await this.settings.resolveWithTx(
      tx,
      'SHORTFALL_THRESHOLD',
      clientId,
    );
    return resolved.value;
  }

  /**
   * Create EXACTLY ONE Investigation for a lot whose net shortfall exceeds the
   * configured threshold (Req 10.6), recording the per-item shortfall quantities
   * and their stage-interval attribution, and raising an Admin_Alert through the
   * transactional outbox in the SAME transaction.
   *
   * Idempotent per lot: if a Stage 3-origin Investigation already exists for the
   * lot (e.g. on a Stage 3 re-submission), nothing new is created and it returns
   * false. Returns true only when a fresh Investigation is created.
   */
  async ensureShortfallInvestigation(
    tx: Prisma.TransactionClient,
    input: ShortfallInvestigationInput,
  ): Promise<boolean> {
    const { reconciliation, threshold } = input;
    if (!exceedsShortfallThreshold(reconciliation.lotNetShortfall, threshold)) {
      return false;
    }

    // Idempotency guard (Req 10.6): one auto-Investigation per lot. A prior
    // Stage 3-origin investigation means this is a re-submission — do nothing.
    const existing = await tx.investigation.findFirst({
      where: { lotId: input.lotId, originStage: 'STAGE_3' },
      select: { id: true },
    });
    if (existing) return false;

    // Record the shortfall on the item carrying the largest net shortfall as the
    // Investigation's representative item; the full per-item breakdown +
    // attribution travels on the Admin_Alert payload below.
    const representative = reconciliation.items
      .filter((item) => item.netShortfall > 0)
      .sort((a, b) => b.netShortfall - a.netShortfall)[0];

    await tx.investigation.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        clientId: input.clientId,
        lotId: input.lotId,
        itemTypeId: representative?.itemTypeId ?? reconciliation.items[0]?.itemTypeId,
        shortfallQty: reconciliation.lotNetShortfall,
        originStage: 'STAGE_3',
        status: 'OPEN',
      },
    });

    // Admin_Alert with the per-item net shortfall + stage-interval attribution
    // (Req 10.6), written in the same tx so it commits iff the Stage 3 change
    // commits (Req 25.1).
    await this.outbox.write(tx, {
      tenantId: input.tenantId,
      type: 'SHORTFALL_ALERT',
      payload: {
        lotId: input.lotId,
        clientId: input.clientId,
        threshold,
        lotNetShortfall: reconciliation.lotNetShortfall,
        pickupToTaggingTotal: reconciliation.pickupToTaggingTotal,
        taggingToPackingTotal: reconciliation.taggingToPackingTotal,
        items: reconciliation.items
          .filter((item) => item.netShortfall > 0)
          .map((item) => ({
            itemTypeId: item.itemTypeId,
            bagId: item.bagId,
            netShortfall: item.netShortfall,
            pickupToTagging: item.pickupToTagging,
            taggingToPacking: item.taggingToPacking,
          })),
      },
    });

    return true;
  }
}
