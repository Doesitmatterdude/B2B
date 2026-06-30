import { z } from 'zod';
import { uuid } from './common';

/**
 * Item_Type_Catalog schemas (Requirement 6). The catalog is the system-wide set
 * of Item_Types an Admin maintains; per-client Item_Columns are drawn from it
 * (Req 6.1, 6.2). Shared between the API (DTO validation) and the web app (form
 * resolvers) so validation never drifts.
 */

/**
 * Add an Item_Type to the Item_Type_Catalog (Requirement 6.1). The name mirrors
 * the `ItemTypeCatalog.name` column; `isActive` defaults to true so a freshly
 * added type is immediately selectable as an Item_Column.
 */
export const createItemTypeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  isActive: z.boolean().default(true),
});
export type CreateItemType = z.infer<typeof createItemTypeSchema>;

/**
 * Catalog listing filter (Requirement 6.1). `active` narrows to active/inactive
 * entries; omitting it returns the whole catalog.
 */
export const itemTypeQuerySchema = z.object({
  active: z.coerce.boolean().optional(),
});
export type ItemTypeQuery = z.infer<typeof itemTypeQuerySchema>;

/** A catalog Item_Type as returned to the client. */
export const itemTypeSchema = z.object({
  id: uuid,
  name: z.string(),
  isActive: z.boolean(),
});
export type ItemType = z.infer<typeof itemTypeSchema>;
