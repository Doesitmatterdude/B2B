import { Module } from '@nestjs/common';
import { JobsModule } from '../../modules/jobs/jobs.module';
import { HealthController } from './health.controller';

/**
 * Observability module (task 30.5): exposes the liveness/readiness endpoints.
 * {@link PrismaService} is available from the global PrismaModule; the shared
 * Redis connection (`REDIS_CONNECTION`) is exported by {@link JobsModule}.
 */
@Module({
  imports: [JobsModule],
  controllers: [HealthController],
})
export class HealthModule {}
