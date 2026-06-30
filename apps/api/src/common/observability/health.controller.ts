import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
} from '@nestjs/common';
import type IORedis from 'ioredis';
import { Public } from '../../guards/jwt-auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { REDIS_CONNECTION } from '../../modules/jobs/queue.config';

/** Liveness payload. */
interface LivenessResult {
  status: 'ok';
  uptimeSeconds: number;
}

/** Readiness payload: overall + per-dependency health. */
interface ReadinessResult {
  status: 'ok';
  checks: { database: 'up'; redis: 'up' };
}

/**
 * Health/readiness endpoints (task 30.5, observability).
 *
 *  - `GET /health`    liveness — the process is up and serving (no dependency
 *                     checks), suitable for a container/orchestrator liveness
 *                     probe.
 *  - `GET /readiness` readiness — verifies the critical dependencies (Postgres
 *                     and Redis) are reachable; returns 503 if either is down so
 *                     Cloud Run / a load balancer can withhold traffic until the
 *                     instance is truly ready.
 *
 * Both are `@Public()` so probes need no access token.
 */
@Public()
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CONNECTION) private readonly redis: IORedis,
  ) {}

  @Get('health')
  liveness(): LivenessResult {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  @Get('readiness')
  async readiness(): Promise<ReadinessResult> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable', check: 'database' });
    }
    try {
      const pong = await this.redis.ping();
      if (pong !== 'PONG') throw new Error('unexpected ping reply');
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable', check: 'redis' });
    }
    return { status: 'ok', checks: { database: 'up', redis: 'up' } };
  }
}
