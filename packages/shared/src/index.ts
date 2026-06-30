/**
 * @bls/shared — single source of truth for validation, enums, and units shared
 * between the NestJS API (DTO validation) and the React web app (form resolvers),
 * eliminating drift.
 */

// Enums
export * from './enums';

// Units / helpers
export * from './money';
export * from './datetime';

// Reconciliation math (three-way net shortfall + stage-interval attribution)
export * from './reconciliation';

// Presentation mappings
export * from './client-type-color';

// Common schema primitives
export * from './schemas/common';

// Domain schemas
export * from './schemas/auth.schema';
export * from './schemas/client.schema';
export * from './schemas/schedule.schema';
export * from './schemas/item-type.schema';
export * from './schemas/bag.schema';
export * from './schemas/count.schema';
export * from './schemas/sync.schema';
export * from './schemas/media.schema';
export * from './schemas/lot.schema';
export * from './schemas/discrepancy.schema';
export * from './schemas/investigation.schema';
export * from './schemas/complaint.schema';
export * from './schemas/packing-slip.schema';
export * from './schemas/rate-card.schema';
export * from './schemas/settings.schema';
export * from './schemas/dashboard.schema';
export * from './schemas/analytics.schema';
export * from './schemas/audit.schema';
