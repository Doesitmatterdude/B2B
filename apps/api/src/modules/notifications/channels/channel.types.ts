/**
 * Notification channel abstractions (Req 19.3, 19.4; design "Notifications").
 *
 * Channels are injectable interfaces with provider-stub implementations. The
 * orchestration (WhatsApp-first, SMS on WhatsApp failure, plus web push where
 * subscribed) is expressed once in {@link orchestrateDelivery} so it is
 * unit-testable with fake channels and reused by the notification processor.
 * Real WhatsApp/SMS/VAPID providers are config-driven and may remain stubs in
 * this build.
 */

/** The three delivery channels. */
export type ChannelName = 'WHATSAPP' | 'SMS' | 'WEBPUSH';

/** DI tokens for the injectable channel implementations. */
export const WHATSAPP_CHANNEL = Symbol('WHATSAPP_CHANNEL');
export const SMS_CHANNEL = Symbol('SMS_CHANNEL');
export const WEBPUSH_CHANNEL = Symbol('WEBPUSH_CHANNEL');

/** A resolved recipient with the contact metadata channels need. */
export interface ChannelRecipient {
  userId: string;
  /** E.164 phone for WhatsApp/SMS (Workers carry one; Admins may not). */
  phone?: string | null;
  /** Whether the recipient has an active web push subscription (Req 19.4). */
  hasWebPushSubscription: boolean;
}

/** The rendered alert payload handed to each channel. */
export interface NotificationMessage {
  /** Outbox/event type, e.g. DISCREPANCY_ALERT | SHORTFALL_ALERT | NOTIFICATION. */
  type: string;
  title: string;
  body: string;
  /** The original structured alert payload (lotId, clientId, ...). */
  data: unknown;
}

/** The outcome of a single channel send attempt. */
export interface ChannelResult {
  channel: ChannelName;
  success: boolean;
  /** Optional human detail (provider id, skip reason, error message). */
  detail?: string;
}

/**
 * A delivery channel. Implementations MUST resolve (never reject) for an
 * ordinary non-delivery (e.g. recipient lacks a phone) — returning
 * `success: false` — and SHOULD only throw for a genuinely transient transport
 * error the caller may wish to retry.
 */
export interface NotificationChannel {
  readonly name: ChannelName;
  send(
    recipient: ChannelRecipient,
    message: NotificationMessage,
  ): Promise<ChannelResult>;
}

/** The set of channels the orchestrator drives. */
export interface DeliveryChannels {
  whatsapp: NotificationChannel;
  sms: NotificationChannel;
  webpush: NotificationChannel;
}

/** The aggregate result of delivering one alert to one recipient. */
export interface DeliveryOutcome {
  /** Every channel attempt made, in order. */
  attempts: ChannelResult[];
  /** Channels that successfully delivered (may be more than one). */
  deliveredVia: ChannelName[];
  /** True iff at least one channel delivered. */
  delivered: boolean;
}

/**
 * Deliver one alert to one recipient across the channels (Req 19.3, 19.4):
 *
 *  1. Web push is attempted independently when the recipient is subscribed.
 *  2. WhatsApp is attempted first; on WhatsApp failure SMS is attempted as a
 *     fallback (Req 19.3).
 *
 * Pure with respect to the injected channels, so the WhatsApp -> SMS fallback is
 * directly unit-testable with fakes.
 */
export async function orchestrateDelivery(
  channels: DeliveryChannels,
  recipient: ChannelRecipient,
  message: NotificationMessage,
): Promise<DeliveryOutcome> {
  const attempts: ChannelResult[] = [];
  const deliveredVia: ChannelName[] = [];

  // (1) Web push where the recipient has an active subscription (Req 19.4).
  if (recipient.hasWebPushSubscription) {
    const push = await channels.webpush.send(recipient, message);
    attempts.push(push);
    if (push.success) deliveredVia.push('WEBPUSH');
  }

  // (2) WhatsApp-first, SMS on WhatsApp failure (Req 19.3).
  const whatsapp = await channels.whatsapp.send(recipient, message);
  attempts.push(whatsapp);
  if (whatsapp.success) {
    deliveredVia.push('WHATSAPP');
  } else {
    const sms = await channels.sms.send(recipient, message);
    attempts.push(sms);
    if (sms.success) deliveredVia.push('SMS');
  }

  return { attempts, deliveredVia, delivered: deliveredVia.length > 0 };
}
