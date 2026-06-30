import {
  orchestrateDelivery,
  type ChannelRecipient,
  type ChannelResult,
  type DeliveryChannels,
  type NotificationChannel,
  type NotificationMessage,
} from '../../src/modules/notifications/channels/channel.types';
import { buildMessage } from '../../src/modules/notifications/notifications.service';

/**
 * Unit tests for the WhatsApp -> SMS fallback orchestration (task 29.1, Req
 * 19.3, 19.4). The channels are injectable interfaces, so the fallback is
 * exercised here with deterministic fakes that record their calls.
 */

/** A fake channel returning a fixed result and recording every call. */
function fakeChannel(
  name: ChannelResult['channel'],
  result: boolean,
): NotificationChannel & { calls: number } {
  const ref = {
    name,
    calls: 0,
    async send(): Promise<ChannelResult> {
      ref.calls += 1;
      return { channel: name, success: result };
    },
  };
  return ref;
}

const message: NotificationMessage = {
  type: 'DISCREPANCY_ALERT',
  title: 'Count discrepancy detected',
  body: 'Count discrepancy detected (lot abc)',
  data: { lotId: 'abc' },
};

const withPhone: ChannelRecipient = {
  userId: 'u1',
  phone: '+919999999999',
  hasWebPushSubscription: false,
};

describe('orchestrateDelivery — WhatsApp -> SMS fallback (Req 19.3)', () => {
  it('delivers via WhatsApp and does NOT attempt SMS when WhatsApp succeeds', async () => {
    const whatsapp = fakeChannel('WHATSAPP', true);
    const sms = fakeChannel('SMS', true);
    const webpush = fakeChannel('WEBPUSH', true);
    const channels: DeliveryChannels = { whatsapp, sms, webpush };

    const outcome = await orchestrateDelivery(channels, withPhone, message);

    expect(outcome.delivered).toBe(true);
    expect(outcome.deliveredVia).toEqual(['WHATSAPP']);
    expect(whatsapp.calls).toBe(1);
    expect(sms.calls).toBe(0); // fallback NOT triggered on success
    expect(webpush.calls).toBe(0); // not subscribed
  });

  it('falls back to SMS when WhatsApp fails, and reports SMS delivery', async () => {
    const whatsapp = fakeChannel('WHATSAPP', false);
    const sms = fakeChannel('SMS', true);
    const webpush = fakeChannel('WEBPUSH', true);
    const channels: DeliveryChannels = { whatsapp, sms, webpush };

    const outcome = await orchestrateDelivery(channels, withPhone, message);

    expect(whatsapp.calls).toBe(1);
    expect(sms.calls).toBe(1); // fallback triggered on WhatsApp failure
    expect(outcome.delivered).toBe(true);
    expect(outcome.deliveredVia).toEqual(['SMS']);
  });

  it('reports a non-delivery when both WhatsApp and SMS fail', async () => {
    const whatsapp = fakeChannel('WHATSAPP', false);
    const sms = fakeChannel('SMS', false);
    const webpush = fakeChannel('WEBPUSH', true);
    const channels: DeliveryChannels = { whatsapp, sms, webpush };

    const outcome = await orchestrateDelivery(channels, withPhone, message);

    expect(whatsapp.calls).toBe(1);
    expect(sms.calls).toBe(1);
    expect(outcome.delivered).toBe(false);
    expect(outcome.deliveredVia).toEqual([]);
  });

  it('attempts web push independently when subscribed, alongside WhatsApp', async () => {
    const whatsapp = fakeChannel('WHATSAPP', true);
    const sms = fakeChannel('SMS', true);
    const webpush = fakeChannel('WEBPUSH', true);
    const channels: DeliveryChannels = { whatsapp, sms, webpush };

    const outcome = await orchestrateDelivery(
      channels,
      { ...withPhone, hasWebPushSubscription: true },
      message,
    );

    expect(webpush.calls).toBe(1);
    expect(outcome.deliveredVia).toEqual(['WEBPUSH', 'WHATSAPP']);
    expect(outcome.delivered).toBe(true);
  });
});

describe('buildMessage', () => {
  it('renders a titled message including the lot id', () => {
    const m = buildMessage({
      tenantId: 't',
      type: 'SHORTFALL_ALERT',
      payload: { lotId: 'lot-1', clientId: 'c1' },
    });
    expect(m.type).toBe('SHORTFALL_ALERT');
    expect(m.title).toContain('shortfall');
    expect(m.body).toContain('lot-1');
  });
});
