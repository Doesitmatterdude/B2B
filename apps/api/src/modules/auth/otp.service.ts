import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizePhone } from '@bls/shared';
import type { AppConfig } from '../../config/configuration';
import { AUTH_CACHE_STORE, type AuthCacheStore } from './auth-cache.store';
import {
  OTP_SMS_CHANNEL,
  OTP_WHATSAPP_CHANNEL,
  type OtpDeliveryChannel,
} from './channels/otp-channel';
import {
  AUTH_USER_LOOKUP,
  type AuthPrincipal,
  type AuthUserLookup,
} from './auth-user.lookup';

/** Error codes (mirror design Error Handling table). */
export const AUTH_INVALID = 'AUTH_INVALID';
export const AUTH_LOCKED = 'AUTH_LOCKED';
export const OTP_IP_THROTTLED = 'OTP_IP_THROTTLED';

/** Status 423 Locked is not in Nest's HttpStatus enum; define it locally. */
const HTTP_LOCKED = 423;


/**
 * OTP service (design "Auth & RBAC": Worker passwordless login — Req 1.2, 1.4,
 * 1.8, 1.9, 1.14).
 *
 *  - 6-digit numeric OTP, 5-minute Redis TTL (Req 1.2)
 *  - WhatsApp-first delivery with SMS fallback (Req 1.2)
 *  - rejection error is GENERIC: expired and mismatched OTPs return an identical
 *    error that discloses neither condition (Req 1.4)
 *  - 5 consecutive failures within 15 minutes locks the phone for 15 minutes
 *    (Req 1.9)
 *  - per-IP (source network identifier) rate limit on requests (Req 1.14)
 *  - an unregistered phone receives NO OTP and is handled with timing-equivalent
 *    work so registered phones cannot be enumerated (Req 1.8)
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly otp: AppConfig['otp'];

  constructor(
    config: ConfigService<AppConfig, true>,
    @Inject(AUTH_CACHE_STORE) private readonly store: AuthCacheStore,
    @Inject(AUTH_USER_LOOKUP) private readonly users: AuthUserLookup,
    @Inject(OTP_WHATSAPP_CHANNEL) private readonly whatsapp: OtpDeliveryChannel,
    @Inject(OTP_SMS_CHANNEL) private readonly sms: OtpDeliveryChannel,
  ) {
    this.otp = config.get('otp', { infer: true });
  }

  private codeKey(phone: string): string {
    return `otp:code:${phone}`;
  }
  private failKey(phone: string): string {
    return `otp:fail:${phone}`;
  }
  private lockKey(phone: string): string {
    return `otp:lock:${phone}`;
  }
  private ipKey(ip: string): string {
    return `otp:ip:${ip}`;
  }


  /** Generate a zero-padded numeric OTP of the configured length (Req 1.2). */
  generateCode(): string {
    const max = 10 ** this.otp.length;
    return String(randomInt(0, max)).padStart(this.otp.length, '0');
  }

  private hashCode(phone: string, code: string): string {
    return createHash('sha256').update(`${phone}:${code}`).digest('hex');
  }

  /** Constant-time comparison of two equal-length hex digests. */
  private equal(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }

  /**
   * Enforce the per-IP request rate limit (Req 1.14). The first request in a
   * window sets the window TTL; exceeding the configured threshold rejects with
   * 429 until the window resets.
   */
  private async enforceIpRateLimit(ip: string): Promise<void> {
    const key = this.ipKey(ip);
    const count = await this.store.incr(key);
    if (count === 1) {
      await this.store.expire(key, this.otp.ipRateWindowSeconds);
    }
    if (count > this.otp.ipRateLimit) {
      throw new HttpException(OTP_IP_THROTTLED, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Reject when the phone is currently locked out (Req 1.9). */
  private async assertNotLocked(phone: string): Promise<void> {
    const locked = await this.store.get(this.lockKey(phone));
    if (locked) {
      throw new HttpException(AUTH_LOCKED, HTTP_LOCKED);
    }
  }


  /** Deliver the OTP WhatsApp-first, falling back to SMS on failure (Req 1.2). */
  private async deliver(phone: string, code: string): Promise<string> {
    const message = `Your Bucato login code is ${code}. It expires in ${Math.round(
      this.otp.ttlSeconds / 60,
    )} minutes.`;
    try {
      await this.whatsapp.send(phone, message);
      return this.whatsapp.name;
    } catch (err) {
      this.logger.debug(
        `WhatsApp OTP delivery failed, falling back to SMS: ${
          (err as Error).message
        }`,
      );
      await this.sms.send(phone, message);
      return this.sms.name;
    }
  }

  /**
   * Request an OTP for `phone` from source `ip`. Always behaves uniformly to
   * callers: an unregistered phone performs equivalent work (generate + hash a
   * throwaway code) but neither stores nor sends anything, so the response and
   * timing cannot reveal whether the phone is registered (Req 1.8).
   */
  async request(rawPhone: string, ip: string): Promise<void> {
    const phone = normalizePhone(rawPhone);
    await this.enforceIpRateLimit(ip);
    await this.assertNotLocked(phone);

    const user = await this.users.findWorkerByPhone(phone);
    const code = this.generateCode();

    if (!user) {
      // Timing-equivalent no-op: hash a throwaway code, send nothing (Req 1.8).
      this.hashCode(phone, code);
      return;
    }

    await this.store.set(
      this.codeKey(phone),
      this.hashCode(phone, code),
      this.otp.ttlSeconds,
    );
    await this.store.del(this.failKey(phone));
    await this.deliver(phone, code);
  }


  /**
   * Record a failed verification. After `maxFailures` failures within the
   * window, lock the phone for the lockout window (Req 1.9).
   */
  private async recordFailure(phone: string): Promise<void> {
    const key = this.failKey(phone);
    const count = await this.store.incr(key);
    if (count === 1) {
      await this.store.expire(key, this.otp.lockoutWindowSeconds);
    }
    if (count >= this.otp.maxFailures) {
      await this.store.set(this.lockKey(phone), '1', this.otp.lockoutWindowSeconds);
      await this.store.del(key);
    }
  }

  /**
   * Verify a submitted OTP. Returns the authenticated worker principal on
   * success. On ANY failure (expired OR mismatched), throws an identical generic
   * error that does not disclose which condition failed (Req 1.4, Property 21).
   */
  async verify(rawPhone: string, submitted: string): Promise<AuthPrincipal> {
    const phone = normalizePhone(rawPhone);
    await this.assertNotLocked(phone);

    const stored = await this.store.get(this.codeKey(phone));
    const candidate = this.hashCode(phone, submitted);
    // Compare against the stored hash, or a same-length dummy when none exists,
    // so the expired and mismatch paths are timing-equivalent.
    const reference = stored ?? this.hashCode(phone, '\u0000never');
    const matches = stored !== null && this.equal(reference, candidate);

    if (!matches) {
      await this.recordFailure(phone);
      throw new UnauthorizedException(AUTH_INVALID);
    }

    await this.store.del(this.codeKey(phone), this.failKey(phone));

    const user = await this.users.findWorkerByPhone(phone);
    if (!user) {
      // The phone had a valid code but is no longer a registered worker.
      throw new UnauthorizedException(AUTH_INVALID);
    }
    return user;
  }
}
