import { z } from 'zod';
import { SettingKey } from '../enums';
import { uuid } from './common';

/**
 * Setting schemas (Requirements 10.6, 21.3, 21.4). Shared between the API (DTO
 * validation) and the web app (form resolvers) so validation never drifts.
 *
 * A Setting is an integer-valued configuration row keyed by {@link SettingKey},
 * with a two-level resolution model (design "Data Model Notes" > Setting):
 *  - a tenant-wide default row (`clientId = null`), and
 *  - an optional per-client override row (`clientId` set).
 *
 * `resolve(key, clientId?)` returns the per-client override if present, else the
 * tenant default, else a sensible hardcoded fallback (see
 * {@link SETTING_FALLBACK_DEFAULTS}). This lets later milestones consume:
 *  - `SHORTFALL_THRESHOLD` for reconciliation (M3, Req 10.6),
 *  - `MEDIA_MAX_BYTES` + `SIGNED_URL_TTL_SECONDS` for media hardening (M7, Req 21.3/21.4),
 *  - `OTP_IP_RATE_LIMIT` for the per-IP OTP throttle (Req 1.14).
 */

/**
 * Hardcoded fallback defaults used when neither a per-client override nor a
 * tenant-wide default row exists. Values are deliberately conservative; an Admin
 * can override any of them by writing a Setting row.
 */
export const SETTING_FALLBACK_DEFAULTS: Record<SettingKey, number> = {
  // Net-shortfall quantity that triggers an auto-investigation (Req 10.6).
  SHORTFALL_THRESHOLD: 5,
  // Per-IP OTP request budget within the configured window (Req 1.14).
  OTP_IP_RATE_LIMIT: 10,
  // Maximum accepted media upload size in bytes (10 MiB) (Req 21.3).
  MEDIA_MAX_BYTES: 10 * 1024 * 1024,
  // Signed-URL time-to-live in seconds (15 minutes) (Req 21.4).
  SIGNED_URL_TTL_SECONDS: 15 * 60,
};

/** Where a resolved Setting value came from. */
export const settingSource = z.enum([
  'CLIENT_OVERRIDE',
  'TENANT_DEFAULT',
  'FALLBACK',
]);
export type SettingSource = z.infer<typeof settingSource>;

/**
 * Upsert a Setting (Req 10.6, 21.3, 21.4). Omitting `clientId` writes the
 * tenant-wide default; providing it writes a per-client override. All four
 * supported keys are integer-valued, so `valueInt` is required.
 */
export const upsertSettingSchema = z.object({
  key: SettingKey,
  valueInt: z.number().int().min(0),
  clientId: uuid.optional(),
});
export type UpsertSetting = z.infer<typeof upsertSettingSchema>;

/** A persisted Setting row as returned by the upsert/list endpoints. */
export const settingSchema = z.object({
  id: uuid,
  key: SettingKey,
  clientId: uuid.nullable(),
  valueInt: z.number().int().nullable(),
  valueStr: z.string().nullable(),
});
export type Setting = z.infer<typeof settingSchema>;

/**
 * The resolved value of a Setting for a given (key, clientId?) lookup, plus the
 * `source` it was resolved from (override > tenant default > hardcoded fallback).
 */
export const resolvedSettingSchema = z.object({
  key: SettingKey,
  clientId: uuid.nullable(),
  value: z.number().int(),
  source: settingSource,
});
export type ResolvedSetting = z.infer<typeof resolvedSettingSchema>;
