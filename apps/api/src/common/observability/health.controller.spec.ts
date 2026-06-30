import { ServiceUnavailableException } from '@nestjs/common';
import type IORedis from 'ioredis';
import { HealthController } from './health.controller';
import type { PrismaService } from '../../prisma/prisma.service';

/**
 * Health/readiness endpoint unit tests (task 30.5). Uses lightweight fakes for
 * Prisma and Redis so liveness and the readiness dependency checks are verified
 * without a real database or cache.
 */

function build(opts: {
  dbOk: boolean;
  redisReply: string | (() => never);
}): HealthController {
  const prisma = {
    $queryRaw: async () => {
      if (!opts.dbOk) throw new Error('db down');
      return [{ '?column?': 1 }];
    },
  } as unknown as PrismaService;

  const redis = {
    ping: async () => {
      if (typeof opts.redisReply === 'function') return opts.redisReply();
      return opts.redisReply;
    },
  } as unknown as IORedis;

  return new HealthController(prisma, redis);
}

describe('HealthController (task 30.5)', () => {
  it('liveness reports ok with a non-negative uptime', () => {
    const ctrl = build({ dbOk: true, redisReply: 'PONG' });
    const res = ctrl.liveness();
    expect(res.status).toBe('ok');
    expect(res.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('readiness reports ok when database and redis are reachable', async () => {
    const ctrl = build({ dbOk: true, redisReply: 'PONG' });
    await expect(ctrl.readiness()).resolves.toEqual({
      status: 'ok',
      checks: { database: 'up', redis: 'up' },
    });
  });

  it('readiness returns 503 when the database is down', async () => {
    const ctrl = build({ dbOk: false, redisReply: 'PONG' });
    await expect(ctrl.readiness()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('readiness returns 503 when redis does not reply PONG', async () => {
    const ctrl = build({ dbOk: true, redisReply: 'NOPE' });
    await expect(ctrl.readiness()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
