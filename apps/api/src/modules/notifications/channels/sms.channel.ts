import { Injectable, Logger } from '@nestjs/common';
import {
  type ChannelRecipient,
  type ChannelResult,
  type NotificationChannel,
  type NotificationMessage,
} from './channel.types';

/**
 * SMS fallback delivery channel (Req 19.3). Provider-stub implementation: the
 * live SMS gateway is config-driven and out of scope for this build. The
 * orchestrator only invokes SMS after a WhatsApp delivery failure, so this stub
 * reports success when the recipient has a phone number.
 */
@Injectable()
export class SmsChannel implements NotificationChannel {
  readonly name = 'SMS' as const;
  private readonly logger = new Logger(SmsChannel.name);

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
      `[stub] SMS -> ${recipient.phone}: ${message.type} ${message.title}`,
    );
    return { channel: this.name, success: true, detail: 'stub-delivered' };
  }
}
