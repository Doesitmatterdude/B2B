import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import type {
  ResumableUploadUrl,
  SignedReadUrl,
  StoragePort,
} from './storage.port';

/**
 * GCS-backed {@link StoragePort} (design Deployment: a PRIVATE GCS bucket
 * accessed only via signed URLs, Req 21).
 *
 * This milestone constructs the signed URL strings from the configured bucket +
 * object path and a bounded TTL; the cryptographic signing against GCS service
 * credentials (and tightening TTLs / content rules from Settings) is wired in
 * the M7 media-hardening task (28.2). Keeping it behind the {@link StoragePort}
 * means that hardening lands here without changing {@link MediaService}.
 */
@Injectable()
export class GcsStoragePort implements StoragePort {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  private bucket(): string {
    return this.config.get('media', { infer: true }).bucket;
  }

  async createResumableUploadUrl(input: {
    object: string;
    contentType: string;
    ttlSeconds: number;
  }): Promise<ResumableUploadUrl> {
    const base = `https://storage.googleapis.com/${encodeURIComponent(
      this.bucket(),
    )}/${encodeURIComponent(input.object)}`;
    const uploadUrl =
      `${base}?uploadType=resumable` +
      `&X-Goog-Expires=${input.ttlSeconds}` +
      `&X-Goog-ContentType=${encodeURIComponent(input.contentType)}`;
    return {
      uploadUrl,
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    };
  }

  async createSignedReadUrl(input: {
    object: string;
    ttlSeconds: number;
  }): Promise<SignedReadUrl> {
    const base = `https://storage.googleapis.com/${encodeURIComponent(
      this.bucket(),
    )}/${encodeURIComponent(input.object)}`;
    const url = `${base}?X-Goog-Expires=${input.ttlSeconds}&X-Goog-SignedHeaders=host`;
    return {
      url,
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    };
  }
}
