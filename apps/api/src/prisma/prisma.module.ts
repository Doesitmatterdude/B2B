import { Global, Module } from '@nestjs/common';
import { ContextService } from './context.service';
import { PrismaService } from './prisma.service';

/**
 * Global Prisma module exposing the shared {@link PrismaService} and the
 * {@link ContextService} RLS transaction wrapper to every domain module.
 *
 * Marked `@Global()` so domain modules need not re-import it to inject the
 * Prisma client or run tenant/client-scoped transactions.
 */
@Global()
@Module({
  providers: [PrismaService, ContextService],
  exports: [PrismaService, ContextService],
})
export class PrismaModule {}
