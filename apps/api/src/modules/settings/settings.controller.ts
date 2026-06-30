import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
} from '@nestjs/common';
import {
  SettingKey,
  upsertSettingSchema,
  type ResolvedSetting,
  type Setting,
  type UpsertSetting,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { SettingsService } from './settings.service';

/**
 * Setting management controller (Req 10.6, 21.3, 21.4): `PUT /settings` to
 * upsert a tenant default or per-client override, `GET /settings` to list, and
 * `GET /settings/:key/resolve` to resolve the effective value (override ->
 * default -> fallback). Thin by design — it validates input with the shared
 * `@bls/shared` Zod schemas via {@link ZodValidationPipe} and delegates all
 * logic to {@link SettingsService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6); the
 * service re-checks the `SETTINGS_MANAGE` capability and Postgres RLS enforces
 * tenant scope.
 */
@Controller('settings')
@Roles('ADMIN')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** PUT /settings — upsert a tenant default or per-client override. */
  @Put()
  upsert(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(upsertSettingSchema)) body: UpsertSetting,
  ): Promise<Setting> {
    return this.settings.upsert(principal, body);
  }

  /** GET /settings — list tenant defaults + per-client overrides. */
  @Get()
  list(@CurrentUser() principal: AuthPrincipal): Promise<Setting[]> {
    return this.settings.list(principal);
  }

  /**
   * GET /settings/:key/resolve?clientId= — resolve the effective value of a
   * setting, optionally for a specific client (per-client override beats the
   * tenant default beats the hardcoded fallback).
   */
  @Get(':key/resolve')
  resolve(
    @CurrentUser() principal: AuthPrincipal,
    @Param('key', new ZodValidationPipe(SettingKey)) key: SettingKey,
    @Query('clientId', new ParseUUIDPipe({ optional: true })) clientId?: string,
  ): Promise<ResolvedSetting> {
    return this.settings.resolve(principal, key, clientId);
  }
}
