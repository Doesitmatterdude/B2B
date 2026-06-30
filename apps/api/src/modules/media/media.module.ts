import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { GcsStoragePort } from './gcs-storage.port';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { STORAGE_PORT } from './storage.port';

/**
 * Media module (Req 21). Wires the media controller + {@link MediaService} and
 * binds the {@link STORAGE_PORT} abstraction to the production
 * {@link GcsStoragePort}. Tests override the `STORAGE_PORT` provider with a
 * deterministic in-memory fake, so the upload/signed-URL flow needs no real GCS.
 *
 * Data-access dependencies (`ContextService`, `TenancyService`, `ConfigService`)
 * are provided globally. Exports {@link MediaService} so count modules (M2-M4)
 * can resolve media references when persisting signatures/photos.
 */
@Module({
  imports: [SettingsModule],
  controllers: [MediaController],
  providers: [
    MediaService,
    { provide: STORAGE_PORT, useClass: GcsStoragePort },
  ],
  exports: [MediaService],
})
export class MediaModule {}
