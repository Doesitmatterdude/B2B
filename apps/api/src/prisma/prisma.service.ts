import {
  INestApplication,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Prisma models that do NOT carry a `deletedAt` soft-delete column. Read queries
 * against these models must NOT inject a `deletedAt: null` filter (the column
 * does not exist and Prisma would throw). Keep this in sync with schema.prisma.
 */
const MODELS_WITHOUT_SOFT_DELETE: ReadonlySet<string> = new Set<string>([
  'LotStatusHistory',
  'Signature',
  'InvestigationEvent',
  'Notification',
  'AuditLog',
  'AnalyticsDailyRollup',
  'Outbox',
]);

/** Prisma read actions a soft-delete filter applies to. */
const READ_ACTIONS: ReadonlySet<string> = new Set<string>([
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

/**
 * PrismaService — the single Prisma client for the API.
 *
 * Registers a global READ middleware that injects `deletedAt: null` into read
 * queries so soft-deleted rows are excluded from application reads while being
 * retained in storage (Requirement 3.6). A caller may opt back into deleted rows
 * by passing an explicit `deletedAt` filter (e.g. retention/audit queries).
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log: [
        { level: 'warn', emit: 'stdout' },
        { level: 'error', emit: 'stdout' },
      ],
    });

    // Global soft-delete read middleware (Requirement 3.6).
    this.$use(async (params, next) => {
      if (params.model && MODELS_WITHOUT_SOFT_DELETE.has(params.model)) {
        return next(params);
      }

      // findUnique cannot take non-unique fields in `where`; rewrite to findFirst
      // so we can append the `deletedAt: null` predicate.
      if (params.action === 'findUnique') {
        params.action = 'findFirst';
      } else if (params.action === 'findUniqueOrThrow') {
        params.action = 'findFirstOrThrow';
      }

      if (
        params.action === 'findFirst' ||
        params.action === 'findFirstOrThrow' ||
        READ_ACTIONS.has(params.action)
      ) {
        const args = (params.args ?? {}) as { where?: Record<string, unknown> };
        const where = args.where ?? {};
        if (where.deletedAt === undefined) {
          where.deletedAt = null;
        }
        args.where = where;
        params.args = args;
      }

      return next(params);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Prisma connected');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Enable graceful shutdown hooks so Nest closes the DB connection on exit. */
  async enableShutdownHooks(app: INestApplication): Promise<void> {
    process.on('beforeExit', () => {
      void app.close();
    });
  }

  /** Re-export the Prisma namespace for convenience in consumers. */
  static get Prisma(): typeof Prisma {
    return Prisma;
  }
}
