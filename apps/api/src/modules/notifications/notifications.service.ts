import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { WORKER_ROLES, type Role } from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import {
  orchestrateDelivery,
  type ChannelRecipient,
  type DeliveryChannels,
  type DeliveryOutcome,
  type NotificationChannel,
  type NotificationMessage,
  SMS_CHANNEL,
  WEBPUSH_CHANNEL,
  WHATSAPP_CHANNEL,
} from './channels/channel.types';
import {
  selectRecipients,
  type RecipientCandidate,
} from './recipient-resolution';
import {
  WEBPUSH_SUBSCRIPTION_STORE,
  type WebPushSubscriptionStore,
} from './webpush-subscription.store';

/** The structured payload carried by an Admin_Alert outbox row. */
export interface AlertPayload {
  clientId?: string;
  lotId?: string;
  [key: string]: unknown;
}

/** A notification job as enqueued by the outbox relay. */
export interface NotificationAlert {
  tenantId: string;
  type: string;
  payload: AlertPayload;
}

/** A resolved recipient with the metadata channels need. */
export interface ResolvedRecipient {
  userId: string;
  role: Role;
  phone: string | null;
}

/**
 * Internal notifications service (Req 19; design "Notifications").
 *
 * Resolves recipients for a raised Admin_Alert (Admin + relevant Worker users
 * ONLY, never a Client — Req 19.1, 19.2), then delivers each through the
 * WhatsApp -> SMS fallback chain plus web push where subscribed (Req 19.3,
 * 19.4), persisting one {@link Notification} row per recipient capturing the
 * channel, the delivery result, and `deliveredVia`. Durable retries are provided
 * by the BullMQ notification queue the processor runs on (Req 25.2).
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly channels: DeliveryChannels;

  constructor(
    private readonly context: ContextService,
    @Inject(WHATSAPP_CHANNEL) whatsapp: NotificationChannel,
    @Inject(SMS_CHANNEL) sms: NotificationChannel,
    @Inject(WEBPUSH_CHANNEL) webpush: NotificationChannel,
    @Inject(WEBPUSH_SUBSCRIPTION_STORE)
    private readonly subscriptions: WebPushSubscriptionStore,
  ) {
    this.channels = { whatsapp, sms, webpush };
  }

  /**
   * Resolve the recipient User records for an alert: every active Admin in the
   * tenant plus the Workers relevant to the alert's lot (those who recorded a
   * count on it). Runs as an Admin tenant context so it spans the tenant's
   * clients but never another tenant. Clients are NEVER queried, and the pure
   * {@link selectRecipients} rule provides defence-in-depth (Property 24).
   */
  async resolveRecipients(
    tenantId: string,
    payload: AlertPayload,
  ): Promise<ResolvedRecipient[]> {
    return this.context.runInContext(
      { tenantId, role: 'ADMIN' },
      async (tx) => {
        const admins = await tx.user.findMany({
          where: { role: 'ADMIN', isActive: true },
          select: { id: true, role: true, phone: true },
        });

        const relevantWorkerIds = await this.findRelevantWorkerIds(
          tx,
          payload,
        );
        const workers = relevantWorkerIds.length
          ? await tx.user.findMany({
              where: {
                id: { in: relevantWorkerIds },
                isActive: true,
                role: { in: WORKER_ROLES as Role[] },
              },
              select: { id: true, role: true, phone: true },
            })
          : [];

        const phoneById = new Map<string, string | null>();
        const candidates: RecipientCandidate[] = [];
        for (const u of [...admins, ...workers]) {
          phoneById.set(u.id, u.phone ?? null);
          candidates.push({
            id: u.id,
            party: 'USER',
            role: u.role as Role,
            isActive: true,
            relevant: true,
          });
        }

        return selectRecipients(candidates).map((c) => ({
          userId: c.id,
          role: c.role as Role,
          phone: phoneById.get(c.id) ?? null,
        }));
      },
    );
  }

  /**
   * The Worker users relevant to an alert: those who recorded a count entry on
   * the alert's lot. Falls back to an empty set when the alert has no lot, in
   * which case only Admins are notified.
   */
  private async findRelevantWorkerIds(
    tx: Prisma.TransactionClient,
    payload: AlertPayload,
  ): Promise<string[]> {
    if (!payload.lotId) return [];
    const entries = await tx.countEntry.findMany({
      where: { lotItem: { is: { lotId: payload.lotId } } },
      select: { recordedByUserId: true },
      distinct: ['recordedByUserId'],
    });
    return entries.map((e) => e.recordedByUserId);
  }

  /**
   * Process one notification job: resolve recipients, deliver via the
   * WhatsApp -> SMS chain plus web push where subscribed, and persist a
   * Notification row per recipient. Returns the number of recipients to whom at
   * least one channel delivered. A thrown transport error propagates so BullMQ
   * applies its durable retry/backoff (Req 25.2).
   */
  async processAlert(alert: NotificationAlert): Promise<number> {
    const recipients = await this.resolveRecipients(
      alert.tenantId,
      alert.payload ?? {},
    );
    if (recipients.length === 0) {
      this.logger.debug(
        `no recipients resolved for ${alert.type} (tenant ${alert.tenantId})`,
      );
      return 0;
    }

    const subscribed = await this.subscriptions.findSubscribedUserIds(
      alert.tenantId,
      recipients.map((r) => r.userId),
    );
    const message = buildMessage(alert);

    // Deliver outside any DB transaction so slow channel I/O never holds a
    // connection / RLS transaction open.
    const outcomes: Array<{
      recipient: ResolvedRecipient;
      outcome: DeliveryOutcome;
    }> = [];
    for (const recipient of recipients) {
      const channelRecipient: ChannelRecipient = {
        userId: recipient.userId,
        phone: recipient.phone,
        hasWebPushSubscription: subscribed.has(recipient.userId),
      };
      const outcome = await orchestrateDelivery(
        this.channels,
        channelRecipient,
        message,
      );
      outcomes.push({ recipient, outcome });
    }

    await this.persist(alert, outcomes);
    return outcomes.filter((o) => o.outcome.delivered).length;
  }

  /** Persist one Notification row per recipient in a single tenant context. */
  private async persist(
    alert: NotificationAlert,
    outcomes: Array<{ recipient: ResolvedRecipient; outcome: DeliveryOutcome }>,
  ): Promise<void> {
    await this.context.runInContext(
      { tenantId: alert.tenantId, role: 'ADMIN' },
      async (tx) => {
        for (const { recipient, outcome } of outcomes) {
          await tx.notification.create({
            data: {
              tenantId: alert.tenantId,
              recipientUserId: recipient.userId,
              // Primary attempted channel of the WhatsApp -> SMS chain.
              channel: 'WHATSAPP',
              deliveredVia:
                outcome.deliveredVia.length > 0
                  ? outcome.deliveredVia.join(',')
                  : null,
              status: outcome.delivered ? 'SENT' : 'FAILED',
              payload: {
                type: alert.type,
                alert: (alert.payload ?? {}) as Prisma.InputJsonValue,
                attempts: outcome.attempts as unknown as Prisma.InputJsonValue,
              },
            },
          });
        }
      },
    );
  }
}

/** Render a human-readable message for the alert type (provider-agnostic). */
export function buildMessage(alert: NotificationAlert): NotificationMessage {
  const titles: Record<string, string> = {
    DISCREPANCY_ALERT: 'Count discrepancy detected',
    SHORTFALL_ALERT: 'Lot shortfall exceeds threshold',
    NOTIFICATION: 'Notification',
  };
  const title = titles[alert.type] ?? alert.type;
  const lotId = alert.payload?.lotId;
  const body = lotId ? `${title} (lot ${lotId})` : title;
  return { type: alert.type, title, body, data: alert.payload ?? {} };
}
