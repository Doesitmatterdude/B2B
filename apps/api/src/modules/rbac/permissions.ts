import { Role } from '@bls/shared';

/**
 * The set of coarse-grained actions guarded by RBAC (design "Auth & RBAC" >
 * Role-Based Access Control). Each maps to a capability called out in the
 * requirements:
 *
 *  - Stage count operations (Req 2.3, 2.4, 2.5)
 *  - Plant QC operations: discrepancy classification + defect flagging (Req 2.4)
 *  - Three-way reconciliation (Req 2.5)
 *  - Admin portal capabilities (Req 2.6)
 */
export type Action =
  // Delivery_Boy field operations (Req 2.3)
  | 'STAGE_1_COUNT'
  | 'STAGE_4_COUNT'
  // Tagger plant operations (Req 2.4)
  | 'STAGE_2_COUNT'
  | 'DISCREPANCY_CLASSIFY'
  | 'DEFECT_FLAG'
  // Packer plant operations (Req 2.5)
  | 'STAGE_3_COUNT'
  | 'RECONCILIATION'
  // Admin portal operations (Req 2.6)
  | 'CLIENT_MANAGE'
  | 'SCHEDULE_MANAGE'
  | 'ORDER_MANAGE'
  | 'ANALYTICS_VIEW'
  | 'SETTINGS_MANAGE'
  | 'COMPLAINT_MANAGE'
  | 'REPORT_VIEW';

/** Every action, for exhaustive iteration (used by the consistency property). */
export const ALL_ACTIONS: readonly Action[] = [
  'STAGE_1_COUNT',
  'STAGE_4_COUNT',
  'STAGE_2_COUNT',
  'DISCREPANCY_CLASSIFY',
  'DEFECT_FLAG',
  'STAGE_3_COUNT',
  'RECONCILIATION',
  'CLIENT_MANAGE',
  'SCHEDULE_MANAGE',
  'ORDER_MANAGE',
  'ANALYTICS_VIEW',
  'SETTINGS_MANAGE',
  'COMPLAINT_MANAGE',
  'REPORT_VIEW',
];

/** Every role, for exhaustive iteration. */
export const ALL_ROLES: readonly Role[] = [
  'ADMIN',
  'DELIVERY_BOY',
  'TAGGER',
  'PACKER',
];

/**
 * The role -> permitted-actions matrix. This is the SINGLE source of truth
 * consulted by BOTH the route-guard layer ({@link RolesGuard}) and the
 * service layer ({@link RbacService}), guaranteeing the two layers grant
 * identical (role, action) decisions (design Property 19).
 *
 * Mirrors the design "Role-Based Access Control" table:
 *  - DELIVERY_BOY: Stage 1 / Stage 4 counts; denied Admin portal (2.3)
 *  - TAGGER:       Stage 2 count, discrepancy classification, defect flagging (2.4)
 *  - PACKER:       Stage 3 count, three-way reconciliation (2.5)
 *  - ADMIN:        clients, schedules, orders, analytics, settings, complaints, reports (2.6)
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Action>>> = {
  ADMIN: new Set<Action>([
    'CLIENT_MANAGE',
    'SCHEDULE_MANAGE',
    'ORDER_MANAGE',
    'ANALYTICS_VIEW',
    'SETTINGS_MANAGE',
    'COMPLAINT_MANAGE',
    'REPORT_VIEW',
  ]),
  DELIVERY_BOY: new Set<Action>(['STAGE_1_COUNT', 'STAGE_4_COUNT']),
  TAGGER: new Set<Action>([
    'STAGE_2_COUNT',
    'DISCREPANCY_CLASSIFY',
    'DEFECT_FLAG',
  ]),
  PACKER: new Set<Action>(['STAGE_3_COUNT', 'RECONCILIATION']),
};

/**
 * Pure permission check: does `role` permit `action`? This is the canonical
 * predicate both enforcement layers reduce to (Req 2.2-2.6).
 */
export function roleCan(role: Role, action: Action): boolean {
  return ROLE_PERMISSIONS[role]?.has(action) ?? false;
}

/**
 * The set of roles permitted to perform `action`. Used to derive the `@Roles()`
 * metadata for an action-guarded route from the same matrix, so the route guard
 * and service layer cannot drift (design Property 19).
 */
export function rolesForAction(action: Action): Role[] {
  return ALL_ROLES.filter((role) => roleCan(role, action));
}
