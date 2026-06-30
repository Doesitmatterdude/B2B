import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from './config/config.module';
import { EventsModule } from './common/events/events.module';
import { PrismaModule } from './prisma/prisma.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { OutboxModule } from './modules/outbox/outbox.module';
import { AuthModule } from './modules/auth/auth.module';
import { RbacModule } from './modules/rbac/rbac.module';
import { TenancyModule } from './modules/tenancy/tenancy.module';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';

/**
 * Root application module wiring the foundation (M0) modules:
 *
 *  - {@link ConfigModule}   Zod-validated env + typed config (global)
 *  - {@link PrismaModule}   Prisma client + RLS `runInContext` wrapper (global)
 *  - {@link EventsModule}   in-process domain-event bus (global)
 *  - {@link JobsModule}     BullMQ queue + workers + scheduler (global)
 *  - {@link OutboxModule}   transactional outbox writer + relay (global)
 *  - {@link AuthModule}     Admin password + Worker OTP, rotating refresh
 *  - {@link RbacModule}     matrix-driven role/action permissions (global)
 *  - {@link TenancyModule}  request-context resolution + ownership checks (global)
 *
 * Two RBAC enforcement points are registered globally in the request lifecycle
 * (design "Request Lifecycle and Layering"): {@link JwtAuthGuard} authenticates
 * the access token and attaches the principal, then {@link RolesGuard} enforces
 * route-level `@Roles` metadata. Routes marked `@Public()` (the auth endpoints)
 * bypass authentication. The third enforcement point is Postgres RLS.
 */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    EventsModule,
    JobsModule,
    OutboxModule,
    AuthModule,
    RbacModule,
    TenancyModule,
  ],
  providers: [
    // Order matters: authenticate (JwtAuthGuard) before authorizing (RolesGuard).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
