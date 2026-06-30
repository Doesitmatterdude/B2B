import { z } from 'zod';

/**
 * Zod schema for ALL environment variables consumed by the API.
 *
 * The API fails to boot (process exits non-zero) if any required variable is
 * missing or invalid — there is no silent fallback for security-critical config
 * such as DATABASE_URL, REDIS_URL, or the JWT secrets (Requirements 1.1, 1.7,
 * 21.1, 22.1).
 */

const csv = () =>
  z
    .string()
    .transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean));

export const envSchema = z.object({
  // ── Runtime ────────────────────────────────────────────────────────────────
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGINS: csv().default('http://localhost:5173'),

  // ── Operator tenant (Req 18.2, 25.4) ─────────────────────────────────────────
  // The scheduled analytics rollup iterates tenants (like the outbox relay). For
  // this single-operator build the set is the seeded Operator Tenant; the default
  // mirrors prisma/seed.ts so the rollup processor has a tenant to roll up.
  OPERATOR_TENANT_ID: z
    .string()
    .uuid()
    .default('00000000-0000-4000-8000-000000000001'),

  // ── Database (PostgreSQL 15) ─────────────────────────────────────────────────
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith('postgres'), {
      message: 'DATABASE_URL must be a postgres connection string',
    }),

  // ── Redis 7 ──────────────────────────────────────────────────────────────────
  REDIS_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith('redis'), {
      message: 'REDIS_URL must be a redis connection string',
    }),

  // ── JWT / Auth (Requirement 1) ───────────────────────────────────────────────
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be >= 32 chars'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(32, 'JWT_REFRESH_SECRET must be >= 32 chars'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('7d'),
  CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be >= 32 chars'),
  COOKIE_DOMAIN: z.string().default('localhost'),
  COOKIE_SECURE: z.coerce.boolean().default(false),

  // ── OTP (Requirements 1.2, 1.9, 1.14) ────────────────────────────────────────
  OTP_LENGTH: z.coerce.number().int().min(4).max(10).default(6),
  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_FAILURES: z.coerce.number().int().positive().default(5),
  OTP_LOCKOUT_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(900),
  OTP_IP_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  OTP_IP_RATE_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(900),

  // ── GCS media storage (Requirement 21) ───────────────────────────────────────
  GCP_PROJECT_ID: z.string().min(1),
  GCS_BUCKET: z.string().min(1),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  MEDIA_MAX_BYTES: z.coerce.number().int().positive().default(10_485_760),
  MEDIA_ALLOWED_CONTENT_TYPES: csv().default('image/jpeg,image/png,image/webp'),

  // ── WhatsApp (Requirements 1.2, 19.3) ─────────────────────────────────────────
  WHATSAPP_API_URL: z.string().url().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),

  // ── SMS fallback (Requirements 1.2, 19.3) ─────────────────────────────────────
  SMS_API_URL: z.string().url().optional(),
  SMS_API_KEY: z.string().optional(),
  SMS_SENDER_ID: z.string().optional(),

  // ── Web push VAPID (Requirement 19.4) ─────────────────────────────────────────
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  // ── Rate limiting (Requirement 22.1) ──────────────────────────────────────────
  RATE_LIMIT_CAPACITY: z.coerce.number().int().positive().default(100),
  RATE_LIMIT_REFILL_PER_SECOND: z.coerce
    .number()
    .positive()
    .default(10),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validate `process.env` against {@link envSchema}.
 *
 * Used as the NestJS ConfigModule `validate` hook. On failure it throws with a
 * readable, aggregated message so the process exits during bootstrap rather than
 * running with invalid configuration.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(
      `Invalid environment configuration. The API cannot start:\n${issues}`,
    );
  }
  return parsed.data;
}
