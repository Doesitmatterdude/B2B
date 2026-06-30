import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  mediaFileSchema,
  registerMediaSchema,
  signedUrlResponseSchema,
  uploadUrlRequestSchema,
  uploadUrlResponseSchema,
  type MediaFile,
  type RegisterMedia,
  type SignedUrlResponse,
  type UploadUrlRequest,
  type UploadUrlResponse,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import type { AppConfig } from '../../config/configuration';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { TenancyService } from '../tenancy/tenancy.service';
import { STORAGE_PORT, type StoragePort } from './storage.port';

/** Fields selected when returning a {@link MediaFile} to callers. */
const MEDIA_SELECT = {
  id: true,
  clientId: true,
  kind: true,
  contentType: true,
  sizeBytes: true,
} as const;

/**
 * Media service (Requirement 21). Issues resumable signed UPLOAD urls, registers
 * uploaded objects as `MediaFile` references scoped to a client, and issues
 * bounded-TTL signed READ urls.
 *
 * Storage is a PRIVATE bucket reached only through the injectable
 * {@link StoragePort}, so this service is testable without a real GCS client and
 * the GCS implementation can be hardened later (M7) without changes here.
 *
 * Enforcement layering: the route guard admits workers + Admin; this service
 * resolves the request context and enforces client-scope ownership via
 * {@link TenancyService}; and Postgres RLS scopes every `MediaFile` row to the
 * tenant + (for workers) client. Media-file references carry `clientId` so the
 * worker RLS predicate applies (design Data Model).
 */
@Injectable()
export class MediaService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly config: ConfigService<AppConfig, true>,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  /**
   * Issue a resumable signed upload URL for a new photo/signature object (Req
   * 21.1). The private object path is namespaced by tenant + client + kind so it
   * is unguessable and scope-aligned; the client streams bytes to `uploadUrl`,
   * then calls {@link register} to persist the reference.
   */
  async createUploadUrl(
    principal: AuthPrincipal | undefined,
    input: UploadUrlRequest,
  ): Promise<UploadUrlResponse> {
    const ctx = this.tenancy.resolveContext(principal);
    const data = uploadUrlRequestSchema.parse(input);
    this.tenancy.assertClientInScope(ctx, data.clientId);

    const ttlSeconds = this.signedUrlTtlSeconds();
    const object = `${ctx.tenantId}/${data.clientId}/${data.kind.toLowerCase()}/${randomUUID()}`;
    const issued = await this.storage.createResumableUploadUrl({
      object,
      contentType: data.contentType,
      ttlSeconds,
    });

    return uploadUrlResponseSchema.parse({
      gcsObject: object,
      uploadUrl: issued.uploadUrl,
      expiresAt: issued.expiresAt.toISOString(),
    });
  }

  /**
   * Register an uploaded object as a {@link MediaFile} (Req 21.1). Enforces the
   * configured max size (`MEDIA_TOO_LARGE`); the content-type allowlist is
   * enforced by the shared schema. Persists the reference with the client scope.
   */
  async register(
    principal: AuthPrincipal | undefined,
    input: RegisterMedia,
  ): Promise<MediaFile> {
    const ctx = this.tenancy.resolveContext(principal);
    const data = registerMediaSchema.parse(input);
    this.tenancy.assertClientInScope(ctx, data.clientId);
    this.assertSizeWithinLimit(data.sizeBytes);

    return this.context.runInContext(ctx, async (tx) => {
      const client = await tx.client.findUnique({
        where: { id: data.clientId },
        select: { id: true },
      });
      if (!client) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }

      const row = await tx.mediaFile.create({
        data: {
          id: randomUUID(),
          tenantId: ctx.tenantId,
          clientId: data.clientId,
          kind: data.kind,
          gcsObject: data.gcsObject,
          contentType: data.contentType,
          sizeBytes: data.sizeBytes,
        },
        select: MEDIA_SELECT,
      });
      return mediaFileSchema.parse(row);
    });
  }

  /**
   * Issue a bounded-TTL signed READ url for a stored media file (Req 21.2,
   * 21.4). The lookup runs inside the request's tenant/client RLS context, so a
   * caller can only obtain a URL for media within its authorized scope; an
   * out-of-scope or missing id yields `CROSS_SCOPE`.
   */
  async getReadUrl(
    principal: AuthPrincipal | undefined,
    id: string,
  ): Promise<SignedUrlResponse> {
    const ctx = this.tenancy.resolveContext(principal);
    return this.context.runInContext(ctx, async (tx) => {
      const media = await tx.mediaFile.findUnique({
        where: { id },
        select: { id: true, gcsObject: true },
      });
      if (!media) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target media file does not exist in the authorized scope.',
        });
      }
      const issued = await this.storage.createSignedReadUrl({
        object: media.gcsObject,
        ttlSeconds: this.signedUrlTtlSeconds(),
      });
      return signedUrlResponseSchema.parse({
        url: issued.url,
        expiresAt: issued.expiresAt.toISOString(),
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  private signedUrlTtlSeconds(): number {
    return this.config.get('media', { infer: true }).signedUrlTtlSeconds;
  }

  /** Reject media whose declared size exceeds the configured maximum (Req 21.3). */
  private assertSizeWithinLimit(sizeBytes: number): void {
    const maxBytes = this.config.get('media', { infer: true }).maxBytes;
    if (sizeBytes > maxBytes) {
      throw new AppException('MEDIA_TOO_LARGE', {
        detail: `Media exceeds the maximum allowed size of ${maxBytes} bytes.`,
        errors: { sizeBytes: [`Must not exceed ${maxBytes} bytes`] },
      });
    }
  }
}
