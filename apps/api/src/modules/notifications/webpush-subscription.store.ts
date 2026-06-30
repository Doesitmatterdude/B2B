import { Injectable } from '@nestjs/common';

/** DI token for the {@link WebPushSubscriptionStore} port. */
export const WEBPUSH_SUBSCRIPTION_STORE = Symbol('WEBPUSH_SUBSCRIPTION_STORE');

/**
 * Port resolving whether a recipient currently has an active web push
 * subscription (Req 19.4). Kept as an injectable interface so the real,
 * config-driven VAPID subscription registry can replace the stub without
 * touching the notification orchestration.
 */
export interface WebPushSubscriptionStore {
  /**
   * Return the subset of `userIds` that have at least one active web push
   * subscription.
   */
  findSubscribedUserIds(
    tenantId: string,
    userIds: string[],
  ): Promise<Set<string>>;
}

/**
 * Default stub: this build has no persisted web push subscription registry, so
 * no recipient is reported as subscribed and web push is skipped in favour of
 * the WhatsApp -> SMS chain. Swapping in a real implementation enables Req 19.4
 * delivery without any change to the processor or service.
 */
@Injectable()
export class NoopWebPushSubscriptionStore implements WebPushSubscriptionStore {
  async findSubscribedUserIds(): Promise<Set<string>> {
    return new Set<string>();
  }
}
