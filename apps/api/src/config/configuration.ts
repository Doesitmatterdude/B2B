import type { Env } from './env.validation';

/**
 * Strongly-typed configuration tree assembled from validated env vars.
 *
 * Registered with NestJS `ConfigModule.forRoot({ load: [configuration] })` and
 * consumed via `ConfigService<AppConfig, true>`. By the time this runs, env has
 * already been validated by {@link validateEnv}, so casts here are safe.
 */
export interface AppConfig {
  nodeEnv: Env['NODE_ENV'];
  port: number;
  corsOrigins: string[];
  /** Operator Tenant id the scheduled analytics rollup iterates (Req 18.2, 25.4). */
  operatorTenantId: string;
  database: {
    url: string;
  };
  redis: {
    url: string;
  };
  auth: {
    jwtAccessSecret: string;
    jwtRefreshSecret: string;
    accessTtl: string;
    refreshTtl: string;
    csrfSecret: string;
    cookieDomain: string;
    cookieSecure: boolean;
  };
  otp: {
    length: number;
    ttlSeconds: number;
    maxFailures: number;
    lockoutWindowSeconds: number;
    ipRateLimit: number;
    ipRateWindowSeconds: number;
  };
  media: {
    projectId: string;
    bucket: string;
    credentialsPath?: string;
    signedUrlTtlSeconds: number;
    maxBytes: number;
    allowedContentTypes: string[];
  };
  whatsapp: {
    apiUrl?: string;
    phoneNumberId?: string;
    accessToken?: string;
  };
  sms: {
    apiUrl?: string;
    apiKey?: string;
    senderId?: string;
  };
  webPush: {
    publicKey?: string;
    privateKey?: string;
    subject?: string;
  };
  rateLimit: {
    capacity: number;
    refillPerSecond: number;
  };
}

export const configuration = (): AppConfig => {
  const env = process.env as unknown as Env;
  return {
    nodeEnv: env.NODE_ENV,
    port: Number(env.API_PORT),
    corsOrigins: env.CORS_ORIGINS as unknown as string[],
    operatorTenantId: env.OPERATOR_TENANT_ID,
    database: {
      url: env.DATABASE_URL,
    },
    redis: {
      url: env.REDIS_URL,
    },
    auth: {
      jwtAccessSecret: env.JWT_ACCESS_SECRET,
      jwtRefreshSecret: env.JWT_REFRESH_SECRET,
      accessTtl: env.JWT_ACCESS_TTL,
      refreshTtl: env.JWT_REFRESH_TTL,
      csrfSecret: env.CSRF_SECRET,
      cookieDomain: env.COOKIE_DOMAIN,
      cookieSecure: Boolean(env.COOKIE_SECURE),
    },
    otp: {
      length: Number(env.OTP_LENGTH),
      ttlSeconds: Number(env.OTP_TTL_SECONDS),
      maxFailures: Number(env.OTP_MAX_FAILURES),
      lockoutWindowSeconds: Number(env.OTP_LOCKOUT_WINDOW_SECONDS),
      ipRateLimit: Number(env.OTP_IP_RATE_LIMIT),
      ipRateWindowSeconds: Number(env.OTP_IP_RATE_WINDOW_SECONDS),
    },
    media: {
      projectId: env.GCP_PROJECT_ID,
      bucket: env.GCS_BUCKET,
      credentialsPath: env.GOOGLE_APPLICATION_CREDENTIALS,
      signedUrlTtlSeconds: Number(env.SIGNED_URL_TTL_SECONDS),
      maxBytes: Number(env.MEDIA_MAX_BYTES),
      allowedContentTypes: env.MEDIA_ALLOWED_CONTENT_TYPES as unknown as string[],
    },
    whatsapp: {
      apiUrl: env.WHATSAPP_API_URL,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
    },
    sms: {
      apiUrl: env.SMS_API_URL,
      apiKey: env.SMS_API_KEY,
      senderId: env.SMS_SENDER_ID,
    },
    webPush: {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
    },
    rateLimit: {
      capacity: Number(env.RATE_LIMIT_CAPACITY),
      refillPerSecond: Number(env.RATE_LIMIT_REFILL_PER_SECOND),
    },
  };
};
