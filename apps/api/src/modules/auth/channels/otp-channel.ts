import { Injectable, Logger } from '@nestjs/common';

/**
 * A passwordless-OTP delivery channel (design "Auth & RBAC": WhatsApp-first with
 * SMS fallback — Req 1.2). Kept as an injectable interface so the OTP service is
 * provider-agnostic and testable; the real WhatsApp Business / SMS gateway
 * integrations are wired later (notifications module, task 29.1).
 *
 * `send` MUST reject (throw) when delivery fails so the OTP service can fall
 * back to the next channel.
 */
export interface OtpDeliveryChannel {
  /** Human-readable channel name, recorded as the delivery channel used. */
  readonly name: string;
  /** Deliver `message` to `phone`; throws on delivery failure. */
  send(phone: string, message: string): Promise<void>;
}

/** DI tokens for the WhatsApp (primary) and SMS (fallback) OTP channels. */
export const OTP_WHATSAPP_CHANNEL = Symbol('OTP_WHATSAPP_CHANNEL');
export const OTP_SMS_CHANNEL = Symbol('OTP_SMS_CHANNEL');

/**
 * Default WhatsApp OTP channel placeholder. The real WhatsApp Business API
 * client is wired in task 29.1; until then this logs the attempt. It throws when
 * no WhatsApp configuration is present so the SMS fallback path is exercised in
 * environments where WhatsApp is not configured (Req 1.2).
 */
@Injectable()
export class WhatsAppOtpChannel implements OtpDeliveryChannel {
  readonly name = 'WHATSAPP';
  private readonly logger = new Logger(WhatsAppOtpChannel.name);

  constructor(private readonly configured: boolean) {}

  async send(phone: string, _message: string): Promise<void> {
    if (!this.configured) {
      throw new Error('WhatsApp channel not configured');
    }
    // Real Meta WhatsApp Business send is implemented in the notifications
    // module (task 29.1). Here we only record the dispatch intent.
    this.logger.debug(`WhatsApp OTP dispatch to ${phone}`);
  }
}

/**
 * Default SMS OTP fallback channel placeholder. Real SMS gateway integration is
 * wired in task 29.1.
 */
@Injectable()
export class SmsOtpChannel implements OtpDeliveryChannel {
  readonly name = 'SMS';
  private readonly logger = new Logger(SmsOtpChannel.name);

  constructor(private readonly configured: boolean) {}

  async send(phone: string, _message: string): Promise<void> {
    if (!this.configured) {
      throw new Error('SMS channel not configured');
    }
    this.logger.debug(`SMS OTP dispatch to ${phone}`);
  }
}
