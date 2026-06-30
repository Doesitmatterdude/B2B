import { Module } from '@nestjs/common';
import { ItemCatalogModule } from '../item-catalog/item-catalog.module';
import { Client360Service } from './client-360.service';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

/**
 * Client management module (Req 4). Wires the clients controller + the
 * {@link ClientsService} (CRUD, add-client wizard, roster, item columns,
 * schedule, deactivate) and {@link Client360Service} (the Client 360 view).
 *
 * Imports {@link ItemCatalogModule} to reuse {@link ItemCatalogService} for the
 * catalog-membership restriction when configuring per-client Item_Columns
 * (Req 6.2). Its other data-access dependencies (the global `ContextService`,
 * `@Global` `RbacModule`, and `TenancyModule`) require no extra imports.
 */
@Module({
  imports: [ItemCatalogModule],
  controllers: [ClientsController],
  providers: [ClientsService, Client360Service],
  exports: [ClientsService, Client360Service],
})
export class ClientsModule {}
