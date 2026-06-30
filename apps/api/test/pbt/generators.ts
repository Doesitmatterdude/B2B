import fc from 'fast-check';
import type { ClientType } from '@bls/shared';

/**
 * Base fast-check arbitraries shared by the property-based test suite
 * (clients, lots, count vectors, bags, version drift, and multi-tenant +
 * multi-client datasets). Extended by each property spec.
 *
 * Design note: these arbitraries describe the SHAPE of a dataset (how many
 * tenants/clients/lots, which client types, what count quantities). Concrete
 * UUID primary keys are minted at insert time by the DB harness so that every
 * generated example yields globally-unique, valid Postgres uuids without the
 * arbitrary needing to track uniqueness.
 */

/** All five client types (Requirement glossary / Req 4). */
export const clientTypeArb: fc.Arbitrary<ClientType> = fc.constantFrom(
  'HOTEL',
  'HOSTEL',
  'PG',
  'COACHING_CENTER',
  'SCHOOL',
);

/** Bag-eligible client types (Requirement 7.1, 7.2). */
export const bagEligibleClientTypeArb: fc.Arbitrary<ClientType> =
  fc.constantFrom('HOSTEL', 'PG');

/** A single Stage 1 per-item count value: integer 0..9,999 (Requirement 8.8). */
export const stage1QuantityArb: fc.Arbitrary<number> = fc.integer({
  min: 0,
  max: 9_999,
});

/** A generic per-item count value: integer 0..999,999 (Requirement 7.5). */
export const quantityArb: fc.Arbitrary<number> = fc.integer({
  min: 0,
  max: 999_999,
});

/** A vector of per-item counts (1..6 items per lot). */
export const countVectorArb: fc.Arbitrary<number[]> = fc.array(
  stage1QuantityArb,
  { minLength: 1, maxLength: 6 },
);

/** A bag spec (label/description/tag lengths per Requirement 7.3). */
export interface BagSpec {
  label: string;
  description: string;
  status: 'ACTIVE' | 'INACTIVE';
}

export const bagSpecArb: fc.Arbitrary<BagSpec> = fc.record({
  label: fc.string({ minLength: 1, maxLength: 100 }),
  description: fc.string({ minLength: 0, maxLength: 500 }),
  status: fc.constantFrom<'ACTIVE' | 'INACTIVE'>('ACTIVE', 'INACTIVE'),
});

/**
 * Version drift for optimistic-concurrency testing: a base version captured
 * offline vs the current server version. When equal the entry applies; when
 * different it must be rejected as a conflict (Req 16.7, 16.8).
 */
export const versionDriftArb: fc.Arbitrary<{ base: number; server: number }> =
  fc.record({
    base: fc.integer({ min: 0, max: 20 }),
    server: fc.integer({ min: 0, max: 20 }),
  });

/** A lot's shape: a vector of per-item Stage 1 counts. */
export interface LotSpec {
  items: number[];
  /** Whether this lot is soft-deleted (used by Property 5). */
  deleted: boolean;
}

export const lotSpecArb: fc.Arbitrary<LotSpec> = fc.record({
  items: countVectorArb,
  deleted: fc.boolean(),
});

/** A client's shape within a tenant. */
export interface ClientSpec {
  clientType: ClientType;
  lots: LotSpec[];
}

export const clientSpecArb: fc.Arbitrary<ClientSpec> = fc.record({
  clientType: clientTypeArb,
  lots: fc.array(lotSpecArb, { minLength: 1, maxLength: 4 }),
});

/** A tenant's shape: 2..4 clients so cross-client cases are always present. */
export interface TenantSpec {
  clients: ClientSpec[];
}

export const tenantSpecArb: fc.Arbitrary<TenantSpec> = fc.record({
  clients: fc.array(clientSpecArb, { minLength: 2, maxLength: 4 }),
});

/**
 * A multi-tenant + multi-client dataset: 2..3 tenants, each with 2..4 clients,
 * each client with 1..4 lots. Guarantees the cross-tenant and cross-client
 * structure needed by the isolation properties (Property 1, 4, 5).
 */
export interface DatasetSpec {
  tenants: TenantSpec[];
}

export const datasetArb: fc.Arbitrary<DatasetSpec> = fc.record({
  tenants: fc.array(tenantSpecArb, { minLength: 2, maxLength: 3 }),
});
