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
import { ItemCatalogModule } from './modules/item-catalog/item-catalog.module';
import { ClientsModule } from './modules/clients/clients.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { BagsModule } from './modules/bags/bags.module';
import { RateCardsModule } from './modules/rate-cards/rate-cards.module';
import { SettingsModule } from './modules/settings/settings.module';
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
 *  - {@link ItemCatalogModule}  Item_Type_Catalog management (M1, Req 6)
 *  - {@link ClientsModule}  Client management + Client 360 (M1, Req 4)
 *  - {@link SchedulesModule}  Schedule calendar + holidays (M1, Req 5)
 *  - {@link BagsModule}     Bag assignment + tag uniqueness + totals (M1, Req 7)
 *  - {@link RateCardsModule}  Rate-card persistence, no invoicing (M1, Req 23)
 *  - {@link SettingsModule}  Tenant/per-client settings + resolution (M1, Req 10.6/21)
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
    ItemCatalogModule,
    ClientsModule,
    SchedulesModule,
    BagsModule,
    RateCardsModule,
    SettingsModule,
  ],
  providers: [
    // Order matters: authenticate (JwtAuthGuard) before authorizing (RolesGuard).
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
