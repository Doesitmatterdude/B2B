import { Module } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule } from './config/config.module';
import { EventsModule } from './common/events/events.module';
import { PrismaModule } from './prisma/prisma.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { OutboxModule } from './modules/outbox/outbox.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AuthModule } from './modules/auth/auth.module';
import { RbacModule } from './modules/rbac/rbac.module';
import { TenancyModule } from './modules/tenancy/tenancy.module';
import { ItemCatalogModule } from './modules/item-catalog/item-catalog.module';
import { ClientsModule } from './modules/clients/clients.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { BagsModule } from './modules/bags/bags.module';
import { RateCardsModule } from './modules/rate-cards/rate-cards.module';
import { SettingsModule } from './modules/settings/settings.module';
import { CountsModule } from './modules/counts/counts.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { LotsModule } from './modules/lots/lots.module';
import { InvestigationsModule } from './modules/investigations/investigations.module';
import { ComplaintsModule } from './modules/complaints/complaints.module';
import { MediaModule } from './modules/media/media.module';
import { SyncModule } from './modules/sync/sync.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AuditModule } from './modules/audit/audit.module';
import { HealthModule } from './common/observability/health.module';
import { RequestIdMiddleware } from './common/observability/request-id.middleware';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { RateLimitGuard } from './guards/rate-limit.guard';
import {
  RATE_LIMIT_STORE,
  RedisRateLimitStore,
} from './guards/rate-limit.store';
import { REDIS_CONNECTION } from './modules/jobs/queue.config';
import type IORedis from 'ioredis';
import { AuditInterceptor } from './interceptors/audit.interceptor';

/**
 * Root application module wiring the foundation (M0) modules:
 *
 *  - {@link ConfigModule}   Zod-validated env + typed config (global)
 *  - {@link PrismaModule}   Prisma client + RLS `runInContext` wrapper (global)
 *  - {@link EventsModule}   in-process domain-event bus (global)
 *  - {@link JobsModule}     BullMQ queue + workers + scheduler (global)
 *  - {@link OutboxModule}   transactional outbox writer + relay (global)
 *  - {@link NotificationsModule}  internal WhatsApp->SMS->web push delivery (M7, Req 19)
 *  - {@link AuthModule}     Admin password + Worker OTP, rotating refresh
 *  - {@link RbacModule}     matrix-driven role/action permissions (global)
 *  - {@link TenancyModule}  request-context resolution + ownership checks (global)
 *  - {@link ItemCatalogModule}  Item_Type_Catalog management (M1, Req 6)
 *  - {@link ClientsModule}  Client management + Client 360 (M1, Req 4)
 *  - {@link SchedulesModule}  Schedule calendar + holidays (M1, Req 5)
 *  - {@link BagsModule}     Bag assignment + tag uniqueness + totals (M1, Req 7)
 *  - {@link RateCardsModule}  Rate-card persistence, no invoicing (M1, Req 23)
 *  - {@link SettingsModule}  Tenant/per-client settings + resolution (M1, Req 10.6/21)
 *  - {@link CountsModule}   Stage 1 pickup + Stage 2 tagging + Stage 3 packing + CountEntry roll-up (M2/M3, Req 8/9/10/12.6)
 *  - {@link ReconciliationModule}  three-way reconciliation + threshold investigation (M3, Req 10.3-10.6)
 *  - {@link LotsModule}     wash-pipeline lifecycle transitions + status board (M3, Req 13)
 *  - {@link InvestigationsModule}  shortfall investigation case lifecycle (M4, Req 14)
 *  - {@link ComplaintsModule}  client complaint log + status lifecycle (M4, Req 15)
 *  - {@link MediaModule}    GCS upload + bounded-TTL signed URLs (M2, Req 21)
 *  - {@link SyncModule}     offline batch sync: idempotent dedupe + version conflict (M2, Req 16)
 *  - {@link DashboardModule}  operational KPIs + today schedule + alert strip + Laundry Pulse (M6, Req 17)
 *  - {@link AnalyticsModule}  incremental daily rollups + reports + CSV/PDF export (M6, Req 18)
 *  - {@link AuditModule}    append-only immutable audit log + Admin read API (M7, Req 20)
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
    NotificationsModule,
    AuthModule,
    RbacModule,
    TenancyModule,
    ItemCatalogModule,
    ClientsModule,
    SchedulesModule,
    BagsModule,
    RateCardsModule,
    SettingsModule,
    CountsModule,
    ReconciliationModule,
    LotsModule,
    InvestigationsModule,
    ComplaintsModule,
    MediaModule,
    SyncModule,
    DashboardModule,
    AnalyticsModule,
    AuditModule,
    HealthModule,
  ],
  providers: [
    // Order matters: authenticate (JwtAuthGuard) before authorizing (RolesGuard).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Redis token-bucket rate limiting (Req 22.1). Registered AFTER the auth
    // guards so `request.user` is available for per-user keying; `@Public()`
    // routes (login/OTP) carry no principal and are limited per source IP. The
    // store is bound over the shared (global) Redis connection.
    {
      provide: RATE_LIMIT_STORE,
      inject: [REDIS_CONNECTION],
      useFactory: (redis: IORedis) => new RedisRateLimitStore(redis),
    },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    // Append-only audit logging of data modifications + permission-denied
    // events across the request pipeline (Req 20.1).
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  /**
   * Bind the request/trace-id middleware to every route (task 30.5) so each
   * request carries a correlation id available to the structured JSON logger.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
