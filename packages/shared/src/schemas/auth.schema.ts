import { z } from 'zod';

/**
 * Auth payload schemas (Requirement 1). Single source of truth shared by the
 * NestJS API (request validation) and the React app (form resolvers).
 *
 * Covers the five documented endpoints (task 4.3):
 *   POST /auth/login        (Admin email + password — Req 1.1, 1.7)
 *   POST /auth/otp/request   (Worker phone — Req 1.2, 1.8, 1.14)
 *   POST /auth/otp/verify    (Worker phone + OTP — Req 1.3, 1.4, 1.9)
 *   POST /auth/refresh       (cookie refresh token + CSRF — Req 1.5, 1.11-1.13)
 *   POST /auth/logout        (revoke family — Req 1.10)
 */

/**
 * Normalize a raw phone string for storage/lookup: strip spaces, dashes and
 * parentheses while preserving a leading `+`. Keeps OTP request/verify lookups
 * consistent regardless of how the user typed the number.
 */
export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d]/g, '');
  return hasPlus ? `+${digits}` : digits;
}

const phoneField = z
  .string()
  .min(8)
  .max(20)
  .transform((v) => normalizePhone(v))
  .refine((v) => /^\+?\d{7,15}$/.test(v), {
    message: 'phone must be 7-15 digits, optionally prefixed with +',
  });

/** Admin email/password login (Requirement 1.1, 1.7). */
export const adminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type AdminLogin = z.infer<typeof adminLoginSchema>;

/** Worker OTP request by phone (Requirement 1.2, 1.8, 1.14). */
export const otpRequestSchema = z.object({
  phone: phoneField,
});
export type OtpRequest = z.infer<typeof otpRequestSchema>;

/** Worker OTP verification (Requirement 1.3, 1.4). */
export const otpVerifySchema = z.object({
  phone: phoneField,
  otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 numeric digits'),
});
export type OtpVerify = z.infer<typeof otpVerifySchema>;

/**
 * Access token returned to the client (held in memory only — Req 1.13). The
 * refresh token is NEVER part of a JSON body; it is delivered exclusively in an
 * httpOnly + Secure + SameSite cookie.
 */
export const authTokensSchema = z.object({
  accessToken: z.string(),
  expiresInSeconds: z.number().int().positive(),
});
export type AuthTokens = z.infer<typeof authTokensSchema>;

/**
 * Login / OTP-verify response: the in-memory access token plus the CSRF token
 * the client must echo (double-submit) on cookie-authenticated mutating
 * endpoints such as /auth/refresh and /auth/logout (Req 1.13).
 */
export const authSessionSchema = authTokensSchema.extend({
  csrfToken: z.string(),
});
export type AuthSession = z.infer<typeof authSessionSchema>;

/**
 * Generic OTP-request acknowledgement. The same shape is returned whether or
 * not the phone is registered, so the response cannot be used to enumerate
 * registered workers (Req 1.8).
 */
export const otpRequestResponseSchema = z.object({
  status: z.literal('ok'),
});
export type OtpRequestResponse = z.infer<typeof otpRequestResponseSchema>;

/** Logout acknowledgement (Req 1.10). */
export const logoutResponseSchema = z.object({
  status: z.literal('ok'),
});
export type LogoutResponse = z.infer<typeof logoutResponseSchema>;

/** Cookie + header names used by the cookie-based refresh + CSRF scheme. */
export const REFRESH_COOKIE_NAME = 'bls_refresh_token';
export const CSRF_COOKIE_NAME = 'bls_csrf_token';
export const CSRF_HEADER_NAME = 'x-csrf-token';
