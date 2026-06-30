import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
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
import type { RequestContext } from '../tenancy/request-context';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { SettingsService } from '../settings/settings.service';
import { TenancyService } from '../tenancy/tenancy.service';
import {
  boundSignedUrlTtlSeconds,
  isContentTypeAllowed,
  isSignedUrlExpired,
  isWithinMaxSize,
} from './media-policy';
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
  /** Overridable clock — tests substitute a deterministic source. */
  now: () => number = () => Date.now();

  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly settings: SettingsService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  /**
   * Issue a resumable signed upload URL for a new photo/signature object (Req
   * 21.1). The private object path is namespaced by tenant + client + kind so it
   * is unguessable and scope-aligned; the client streams bytes to `uploadUrl`,
   * then calls {@link register} to persist the reference.
   *
   * Hardening (Req 21.3, 21.4): the content type is validated against the
   * configured allowlist before any URL is minted (`MEDIA_TYPE_REJECTED`), the
   * caller must be authorized for the target client, and the upload URL carries
   * a bounded TTL resolved from the `SIGNED_URL_TTL_SECONDS` Setting.
   */
  async createUploadUrl(
    principal: AuthPrincipal | undefined,
    input: UploadUrlRequest,
  ): Promise<UploadUrlResponse> {
    const ctx = this.tenancy.resolveContext(principal);
    const data = uploadUrlRequestSchema.parse(input);
    // Authorization (tenant/client scope) BEFORE issuing any URL (Req 21).
    this.tenancy.assertClientInScope(ctx, data.clientId);
    this.assertContentTypeAllowed(data.contentType);

    const ttlSeconds = await this.signedUrlTtlSeconds(ctx, data.clientId);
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
   * Register an uploaded object as a {@link MediaFile} (Req 21.1, 21.3).
   * Enforces the content-type allowlist (`MEDIA_TYPE_REJECTED`) and the
   * per-client/tenant `MEDIA_MAX_BYTES` Setting (`MEDIA_TOO_LARGE`) before
   * persisting the client-scoped reference.
   */
  async register(
    principal: AuthPrincipal | undefined,
    input: RegisterMedia,
  ): Promise<MediaFile> {
    const ctx = this.tenancy.resolveContext(principal);
    const data = registerMediaSchema.parse(input);
    this.tenancy.assertClientInScope(ctx, data.clientId);
    this.assertContentTypeAllowed(data.contentType);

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

      await this.assertSizeWithinLimit(tx, data.clientId, data.sizeBytes);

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
   * out-of-scope or missing id yields `CROSS_SCOPE`. The TTL is resolved from
   * the `SIGNED_URL_TTL_SECONDS` Setting and bounded; a URL that the storage
   * port returns already expired is rejected rather than handed back.
   */
  async getReadUrl(
    principal: AuthPrincipal | undefined,
    id: string,
  ): Promise<SignedUrlResponse> {
    const ctx = this.tenancy.resolveContext(principal);
    return this.context.runInContext(ctx, async (tx) => {
      const media = await tx.mediaFile.findUnique({
        where: { id },
        select: { id: true, clientId: true, gcsObject: true },
      });
      if (!media) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target media file does not exist in the authorized scope.',
        });
      }
      const ttlSeconds = await this.signedUrlTtlSeconds(ctx, media.clientId, tx);
      const issued = await this.storage.createSignedReadUrl({
        object: media.gcsObject,
        ttlSeconds,
      });
      // Defence in depth: never hand back an already-expired signed URL (Req 21.4).
      if (isSignedUrlExpired(issued.expiresAt.getTime(), this.now())) {
        throw new AppException('MEDIA_URL_EXPIRED', {
          detail: 'Signed URL is expired.',
        });
      }
      return signedUrlResponseSchema.parse({
        url: issued.url,
        expiresAt: issued.expiresAt.toISOString(),
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Resolve the bounded signed-URL TTL (seconds) for a client from the
   * `SIGNED_URL_TTL_SECONDS` Setting (per-client override -> tenant default ->
   * fallback), then clamp it into the safe `[MIN, MAX]` window (Req 21.4). When
   * an existing transaction is supplied it resolves within it to avoid nesting.
   */
  private async signedUrlTtlSeconds(
    ctx: RequestContext,
    clientId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const resolved = tx
      ? await this.settings.resolveWithTx(tx, 'SIGNED_URL_TTL_SECONDS', clientId)
      : await this.settings.resolveWithContext(
          ctx,
          'SIGNED_URL_TTL_SECONDS',
          clientId,
        );
    return boundSignedUrlTtlSeconds(resolved.value);
  }

  /** Reject a content type outside the configured allowlist (Req 21.3). */
  private assertContentTypeAllowed(contentType: string): void {
    const allowed = this.config.get('media', { infer: true }).allowedContentTypes;
    if (!isContentTypeAllowed(contentType, allowed)) {
      throw new AppException('MEDIA_TYPE_REJECTED', {
        detail: `Content type ${contentType} is not allowed.`,
        errors: { contentType: ['Unsupported media type'] },
      });
    }
  }

  /**
   * Reject media whose declared size exceeds the configured maximum (Req 21.3).
   * The limit comes from the `MEDIA_MAX_BYTES` Setting (per-client override ->
   * tenant default -> fallback), resolved within the active transaction.
   */
  private async assertSizeWithinLimit(
    tx: Prisma.TransactionClient,
    clientId: string,
    sizeBytes: number,
  ): Promise<void> {
    const resolved = await this.settings.resolveWithTx(
      tx,
      'MEDIA_MAX_BYTES',
      clientId,
    );
    const maxBytes = resolved.value;
    if (!isWithinMaxSize(sizeBytes, maxBytes)) {
      throw new AppException('MEDIA_TOO_LARGE', {
        detail: `Media exceeds the maximum allowed size of ${maxBytes} bytes.`,
        errors: { sizeBytes: [`Must not exceed ${maxBytes} bytes`] },
      });
    }
  }
}
