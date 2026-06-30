import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { ContextService, type RequestContext } from '../../prisma/context.service';
import type { AppConfig } from '../../config/configuration';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import type { SettingsService } from '../settings/settings.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { MAX_SIGNED_URL_TTL_SECONDS } from './media-policy';
import { MediaService } from './media.service';
import type { StoragePort } from './storage.port';

/**
 * Unit tests for the media service (tasks 14.3 + 28.2). The injectable
 * StoragePort + SettingsService let us exercise the upload/register/read-url
 * flow and the M7 hardening (content-type allowlist, Setting-driven size limit,
 * bounded signed-URL TTL, expired-URL rejection) with deterministic in-memory
 * fakes instead of a real GCS client or database.
 */

interface MediaRow {
  id: string;
  tenantId: string;
  clientId: string;
  kind: string;
  gcsObject: string;
  contentType: string;
  sizeBytes: number;
  deletedAt: Date | null;
}

class MediaMemDb {
  readonly clients: { id: string; tenantId: string }[] = [];
  readonly media: MediaRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  seedClient(tenantId: string): string {
    const id = randomUUID();
    this.clients.push({ id, tenantId });
    return id;
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const client = {
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId,
        );
        return row ? { id: row.id } : null;
      },
    };
    const mediaFile = {
      async create(args: { data: Record<string, unknown> }) {
        const row: MediaRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          kind: args.data.kind as string,
          gcsObject: args.data.gcsObject as string,
          contentType: args.data.contentType as string,
          sizeBytes: args.data.sizeBytes as number,
          deletedAt: null,
        };
        db.media.push(row);
        return {
          id: row.id,
          clientId: row.clientId,
          kind: row.kind,
          contentType: row.contentType,
          sizeBytes: row.sizeBytes,
        };
      },
      async findUnique(args: { where: { id: string } }) {
        const row = db.media.find(
          (m) => m.id === args.where.id && m.tenantId === tenantId && m.deletedAt === null,
        );
        return row ? { id: row.id, gcsObject: row.gcsObject } : null;
      },
    };
    return { client, mediaFile } as unknown as Prisma.TransactionClient;
  }
}

const fakeStorage: StoragePort = {
  async createResumableUploadUrl({ object, ttlSeconds }) {
    return {
      uploadUrl: `mem://upload/${object}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    };
  },
  async createSignedReadUrl({ object, ttlSeconds }) {
    return {
      url: `mem://read/${object}`,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
    };
  },
};

const fakeConfig = {
  get: () => ({
    signedUrlTtlSeconds: 600,
    maxBytes: 5_000_000,
    bucket: 'bls-media',
    // Configurable allowlist is a SUBSET of the shared schema enum (webp omitted)
    // so the service-level allowlist check is exercised independently of zod.
    allowedContentTypes: ['image/jpeg', 'image/png'],
  }),
} as unknown as ConfigService<AppConfig, true>;

/**
 * Fake SettingsService resolving the media limits used by the hardened flow.
 * `mediaMaxBytes`/`signedUrlTtlSeconds` are configurable per test so we can
 * exercise the size limit and TTL bounding deterministically.
 */
function fakeSettings(opts?: {
  mediaMaxBytes?: number;
  signedUrlTtlSeconds?: number;
}): SettingsService {
  const values: Record<string, number> = {
    MEDIA_MAX_BYTES: opts?.mediaMaxBytes ?? 5_000_000,
    SIGNED_URL_TTL_SECONDS: opts?.signedUrlTtlSeconds ?? 600,
  };
  const resolve = (key: string) =>
    Promise.resolve({ key, clientId: null, value: values[key], source: 'FALLBACK' });
  return {
    resolveWithTx: (_tx: unknown, key: string) => resolve(key),
    resolveWithContext: (_ctx: unknown, key: string) => resolve(key),
  } as unknown as SettingsService;
}

function build(opts?: {
  mediaMaxBytes?: number;
  signedUrlTtlSeconds?: number;
}): { service: MediaService; db: MediaMemDb } {
  const db = new MediaMemDb();
  const service = new MediaService(
    db.asContextService(),
    new TenancyService(),
    fakeConfig,
    fakeSettings(opts),
    fakeStorage,
  );
  return { service, db };
}

function worker(tenantId: string, clientId: string): AuthPrincipal {
  return { userId: randomUUID(), tenantId, role: 'DELIVERY_BOY', clientScope: [clientId] };
}

describe('MediaService', () => {
  it('issues a resumable upload URL with a tenant/client-namespaced object (Req 21.1)', async () => {
    const { service } = build();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const res = await service.createUploadUrl(worker(tenantId, clientId), {
      clientId,
      kind: 'SIGNATURE',
      contentType: 'image/png',
    });
    expect(res.gcsObject.startsWith(`${tenantId}/${clientId}/signature/`)).toBe(true);
    expect(res.uploadUrl).toBe(`mem://upload/${res.gcsObject}`);
    expect(typeof res.expiresAt).toBe('string');
  });

  it('registers an uploaded object as a client-scoped MediaFile (Req 21.1)', async () => {
    const { service, db } = build();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    const media = await service.register(worker(tenantId, clientId), {
      clientId,
      kind: 'PHOTO',
      gcsObject: `${tenantId}/${clientId}/photo/x`,
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    });
    expect(media.clientId).toBe(clientId);
    expect(db.media).toHaveLength(1);
  });

  it('rejects media exceeding the configured max size with MEDIA_TOO_LARGE (Req 21.3)', async () => {
    const { service, db } = build();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    await expect(
      service.register(worker(tenantId, clientId), {
        clientId,
        kind: 'PHOTO',
        gcsObject: 'o',
        contentType: 'image/jpeg',
        sizeBytes: 9_000_000,
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_TOO_LARGE' });
  });

  it('returns a bounded-TTL signed read URL, and CROSS_SCOPE for unknown ids (Req 21.2)', async () => {
    const { service, db } = build();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    const media = await service.register(worker(tenantId, clientId), {
      clientId,
      kind: 'PHOTO',
      gcsObject: `${tenantId}/${clientId}/photo/y`,
      contentType: 'image/jpeg',
      sizeBytes: 2048,
    });

    const url = await service.getReadUrl(worker(tenantId, clientId), media.id);
    expect(url.url).toBe(`mem://read/${tenantId}/${clientId}/photo/y`);

    await expect(
      service.getReadUrl(worker(tenantId, clientId), randomUUID()),
    ).rejects.toMatchObject({ code: 'CROSS_SCOPE' });
  });

  it('rejects a disallowed content type with MEDIA_TYPE_REJECTED on upload (Req 21.3)', async () => {
    const { service } = build();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    // image/webp is valid per the shared schema enum but excluded by the
    // configured allowlist, so the service-level check rejects it.
    await expect(
      service.createUploadUrl(worker(tenantId, clientId), {
        clientId,
        kind: 'PHOTO',
        contentType: 'image/webp',
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_TYPE_REJECTED' });
  });

  it('rejects registering a disallowed content type with MEDIA_TYPE_REJECTED (Req 21.3)', async () => {
    const { service, db } = build();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    await expect(
      service.register(worker(tenantId, clientId), {
        clientId,
        kind: 'PHOTO',
        gcsObject: 'o',
        contentType: 'image/webp',
        sizeBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_TYPE_REJECTED' });
  });

  it('uses the per-client MEDIA_MAX_BYTES Setting to bound size (Req 21.3)', async () => {
    // Setting lowers the max to 2KB; a 3KB upload is rejected even though the
    // env default (5MB) would allow it.
    const { service, db } = build({ mediaMaxBytes: 2048 });
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    await expect(
      service.register(worker(tenantId, clientId), {
        clientId,
        kind: 'PHOTO',
        gcsObject: 'o',
        contentType: 'image/jpeg',
        sizeBytes: 3072,
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_TOO_LARGE' });

    // A 1KB upload within the Setting limit succeeds.
    const ok = await service.register(worker(tenantId, clientId), {
      clientId,
      kind: 'PHOTO',
      gcsObject: 'o2',
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    });
    expect(ok.sizeBytes).toBe(1024);
  });

  it('bounds the signed-URL TTL even when the Setting is excessive (Req 21.4)', async () => {
    // Setting requests a 1-day TTL; issued URL must be capped to the max bound.
    const { service } = build({ signedUrlTtlSeconds: 86_400 });
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const before = Date.now();
    const res = await service.createUploadUrl(worker(tenantId, clientId), {
      clientId,
      kind: 'PHOTO',
      contentType: 'image/jpeg',
    });
    const ttlMs = new Date(res.expiresAt).getTime() - before;
    expect(ttlMs).toBeLessThanOrEqual(MAX_SIGNED_URL_TTL_SECONDS * 1000 + 50);
    expect(ttlMs).toBeGreaterThan(0);
  });

  it('rejects access through an expired signed read URL (Req 21.4)', async () => {
    const { service, db } = build();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId);
    const media = await service.register(worker(tenantId, clientId), {
      clientId,
      kind: 'PHOTO',
      gcsObject: `${tenantId}/${clientId}/photo/z`,
      contentType: 'image/jpeg',
      sizeBytes: 512,
    });
    // Advance the service clock past the issued URL's bounded expiry.
    service.now = () => Date.now() + (MAX_SIGNED_URL_TTL_SECONDS + 60) * 1000;
    await expect(
      service.getReadUrl(worker(tenantId, clientId), media.id),
    ).rejects.toMatchObject({ code: 'MEDIA_URL_EXPIRED' });
  });
});
