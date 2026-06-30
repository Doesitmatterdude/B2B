import { Global, Module, type Provider } from '@nestjs/common';
import {
  SMS_CHANNEL,
  WEBPUSH_CHANNEL,
  WHATSAPP_CHANNEL,
} from './channels/channel.types';
import { SmsChannel } from './channels/sms.channel';
import { WebPushChannel } from './channels/webpush.channel';
import { WhatsAppChannel } from './channels/whatsapp.channel';
import { NotificationsService } from './notifications.service';
import {
  NoopWebPushSubscriptionStore,
  WEBPUSH_SUBSCRIPTION_STORE,
} from './webpush-subscription.store';

/**
 * Notifications module (task 29.1, Req 19).
 *
 * Binds the three injectable delivery channels (WhatsApp / SMS / web push) and
 * the web push subscription store behind DI tokens so the real, config-driven
 * providers can replace the stubs without touching orchestration, and exports
 * {@link NotificationsService} so the BullMQ notification processor (in
 * {@link JobsModule}) can deliver alerts drained from the transactional outbox.
 *
 * Marked `@Global` so the processor and any future caller can inject the service
 * without re-importing. Its data-access dependency ({@link ContextService}) is
 * already provided globally by `PrismaModule`.
 */
const channelProviders: Provider[] = [
  WhatsAppChannel,
  SmsChannel,
  WebPushChannel,
  { provide: WHATSAPP_CHANNEL, useExisting: WhatsAppChannel },
  { provide: SMS_CHANNEL, useExisting: SmsChannel },
  { provide: WEBPUSH_CHANNEL, useExisting: WebPushChannel },
  {
    provide: WEBPUSH_SUBSCRIPTION_STORE,
    useClass: NoopWebPushSubscriptionStore,
  },
];

@Global()
@Module({
  providers: [NotificationsService, ...channelProviders],
  exports: [NotificationsService],
})
export class NotificationsModule {}
