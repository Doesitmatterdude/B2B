import { Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type IORedis from 'ioredis';
import type { AppConfig } from '../../config/configuration';
import { PrismaModule } from '../../prisma/prisma.module';
import { REDIS_CONNECTION } from '../jobs/queue.config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CsrfGuard } from './csrf.guard';
import { OtpService } from './otp.service';
import { TokenService } from './token.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import {
  AUTH_CACHE_STORE,
  RedisAuthCacheStore,
} from './auth-cache.store';
import {
  AUTH_USER_LOOKUP,
  PrismaAuthUserLookup,
} from './auth-user.lookup';
import {
  OTP_SMS_CHANNEL,
  OTP_WHATSAPP_CHANNEL,
  SmsOtpChannel,
  WhatsAppOtpChannel,
} from './channels/otp-channel';

/** Redis-backed auth cache store bound over the shared Redis connection. */
const cacheStoreProvider: Provider = {
  provide: AUTH_CACHE_STORE,
  inject: [REDIS_CONNECTION],
  useFactory: (redis: IORedis) => new RedisAuthCacheStore(redis),
};

/** WhatsApp OTP channel; "configured" iff WhatsApp env is present. */
const whatsappChannelProvider: Provider = {
  provide: OTP_WHATSAPP_CHANNEL,
  inject: [ConfigService],
  useFactory: (config: ConfigService<AppConfig, true>) =>
    new WhatsAppOtpChannel(Boolean(config.get('whatsapp', { infer: true }).apiUrl)),
};

/** SMS OTP fallback channel; "configured" iff SMS env is present. */
const smsChannelProvider: Provider = {
  provide: OTP_SMS_CHANNEL,
  inject: [ConfigService],
  useFactory: (config: ConfigService<AppConfig, true>) =>
    new SmsOtpChannel(Boolean(config.get('sms', { infer: true }).apiUrl)),
};

const userLookupProvider: Provider = {
  provide: AUTH_USER_LOOKUP,
  useClass: PrismaAuthUserLookup,
};

/**
 * Auth module (Req 1): Admin password login + Worker OTP, rotating refresh with
 * reuse detection, secure cookies + CSRF. Binds the Redis-backed cache store,
 * the WhatsApp/SMS OTP channels, and the Prisma user lookup; exports the token
 * service + JWT strategy so guards (task 5.1) can protect other modules.
 */
@Module({
  imports: [PrismaModule, PassportModule, JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    OtpService,
    JwtStrategy,
    CsrfGuard,
    cacheStoreProvider,
    whatsappChannelProvider,
    smsChannelProvider,
    userLookupProvider,
  ],
  exports: [AuthService, TokenService, OtpService, JwtModule, PassportModule],
})
export class AuthModule {}
