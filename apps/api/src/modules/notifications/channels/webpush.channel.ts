import { Injectable, Logger } from '@nestjs/common';
import {
  type ChannelRecipient,
  type ChannelResult,
  type NotificationChannel,
  type NotificationMessage,
} from './channel.types';

/**
 * Web push delivery channel (Req 19.4). Provider-stub implementation: the live
 * VAPID/Web Push delivery is config-driven and out of scope for this build.
 *
 * Web push is only attempted by the orchestrator when the recipient has an
 * active subscription; this stub guards on that flag defensively and reports a
 * stub delivery.
 */
@Injectable()
export class WebPushChannel implements NotificationChannel {
  readonly name = 'WEBPUSH' as const;
  private readonly logger = new Logger(WebPushChannel.name);

  async send(
    recipient: ChannelRecipient,
    message: NotificationMessage,
  ): Promise<ChannelResult> {
    if (!recipient.hasWebPushSubscription) {
      return {
        channel: this.name,
        success: false,
        detail: 'no active subscription',
      };
    }
    this.logger.debug(
      `[stub] WebPush -> user ${recipient.userId}: ${message.type} ${message.title}`,
    );
    return { channel: this.name, success: true, detail: 'stub-delivered' };
  }
}
