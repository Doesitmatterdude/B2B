import { Module } from '@nestjs/common';
import { ItemCatalogController } from './item-catalog.controller';
import { ItemCatalogService } from './item-catalog.service';

/**
 * Item_Type_Catalog module (Req 6). Wires the catalog controller + service.
 *
 * Its data access depends only on globally-provided foundation services
 * ({@link PrismaModule}'s `ContextService`, plus the `@Global` `RbacModule` and
 * `TenancyModule`), so no extra imports are required. Exports
 * {@link ItemCatalogService} so the clients module (task 8.2) can reuse the
 * catalog-membership check when configuring per-client Item_Columns (Req 6.2).
 */
@Module({
  controllers: [ItemCatalogController],
  providers: [ItemCatalogService],
  exports: [ItemCatalogService],
})
export class ItemCatalogModule {}
