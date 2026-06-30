/**
 * Barrel for the common route/param decorators used across domain modules:
 *  - `@Roles(...)`     route-level RBAC metadata (read by RolesGuard)
 *  - `@CurrentUser()`  inject the authenticated principal
 *  - `@TenantId()`     inject the Operator Tenant id
 *  - `@ClientScope()`  inject the worker's authorized client ids
 *  - `@Idempotent()`   inject the Idempotency-Key header value
 */
export * from './roles.decorator';
export * from './current-user.decorator';
export * from './tenant-id.decorator';
export * from './client-scope.decorator';
export * from './idempotent.decorator';
