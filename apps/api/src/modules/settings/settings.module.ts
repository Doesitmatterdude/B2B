import { Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

/**
 * Setting management module (Req 10.6, 21.3, 21.4). Wires the settings
 * controller + {@link SettingsService} (tenant-wide defaults + optional
 * per-client overrides, with override -> default -> fallback resolution).
 *
 * Its data-access dependencies (the global `ContextService`, the `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally, so no extra imports
 * are required. Exports {@link SettingsService} so later milestones can consume
 * resolved settings — the reconciliation `SHORTFALL_THRESHOLD` (M3, Req 10.6)
 * and the media `MEDIA_MAX_BYTES` / `SIGNED_URL_TTL_SECONDS` limits (M7, Req
 * 21.3/21.4).
 */
@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
