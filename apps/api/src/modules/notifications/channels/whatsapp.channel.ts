import { Injectable, Logger } from '@nestjs/common';
import {
  type ChannelRecipient,
  type ChannelResult,
  type NotificationChannel,
  type NotificationMessage,
} from './channel.types';

/**
 * WhatsApp delivery channel (Req 19.3). Provider-stub implementation: the live
 * WhatsApp Business API integration is config-driven and out of scope for this
 * build, so this stub records the intended send and reports success when the
 * recipient has a phone number to deliver to.
 *
 * A missing phone is an ordinary non-delivery (`success: false`) rather than a
 * thrown error, so the orchestrator falls through to the SMS fallback / web push
 * instead of triggering a queue retry that could never succeed.
 */
@Injectable()
export class WhatsAppChannel implements NotificationChannel {
  readonly name = 'WHATSAPP' as const;
  private readonly logger = new Logger(WhatsAppChannel.name);

  async send(
    recipient: ChannelRecipient,
    message: NotificationMessage,
  ): Promise<ChannelResult> {
    if (!recipient.phone) {
      return {
        channel: this.name,
        success: false,
        detail: 'no phone on file',
      };
    }
    this.logger.debug(
      `[stub] WhatsApp -> ${recipient.phone}: ${message.type} ${message.title}`,
    );
    return { channel: this.name, success: true, detail: 'stub-delivered' };
  }
}
