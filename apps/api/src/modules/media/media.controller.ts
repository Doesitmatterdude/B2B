import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  registerMediaSchema,
  uploadUrlRequestSchema,
  type MediaFile,
  type RegisterMedia,
  type SignedUrlResponse,
  type UploadUrlRequest,
  type UploadUrlResponse,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { MediaService } from './media.service';

/**
 * Media controller (design API Design rows for `media`: `POST /media/upload-url`,
 * `POST /media`, `GET /media/:id/url`). Thin by design — validates with the
 * shared `@bls/shared` schemas via {@link ZodValidationPipe} and delegates to
 * {@link MediaService}.
 *
 * All four roles may capture/read media (Delivery_Boy signatures/photos, plant
 * defect photos, Admin review). The route guard admits them here; tenant +
 * client scope is enforced by the service and Postgres RLS.
 */
@Controller('media')
@Roles('ADMIN', 'DELIVERY_BOY', 'TAGGER', 'PACKER')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** POST /media/upload-url — issue a resumable signed upload URL (Req 21.1). */
  @Post('upload-url')
  @HttpCode(201)
  createUploadUrl(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(uploadUrlRequestSchema)) body: UploadUrlRequest,
  ): Promise<UploadUrlResponse> {
    return this.media.createUploadUrl(principal, body);
  }

  /** POST /media — register an uploaded object as a MediaFile (Req 21.1). */
  @Post()
  @HttpCode(201)
  register(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(registerMediaSchema)) body: RegisterMedia,
  ): Promise<MediaFile> {
    return this.media.register(principal, body);
  }

  /** GET /media/:id/url — bounded-TTL signed read URL (Req 21.2, 21.4). */
  @Get(':id/url')
  getReadUrl(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SignedUrlResponse> {
    return this.media.getReadUrl(principal, id);
  }
}
