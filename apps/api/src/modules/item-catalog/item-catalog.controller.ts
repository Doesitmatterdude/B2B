import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  createItemTypeSchema,
  itemTypeQuerySchema,
  type CreateItemType,
  type ItemType,
  type ItemTypeQuery,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { ItemCatalogService } from './item-catalog.service';

/**
 * Item_Type_Catalog controller (design API Design: `POST /item-types`,
 * `GET /item-types`). Thin by design — it validates input with the shared
 * `@bls/shared` Zod schemas via {@link ZodValidationPipe} and delegates all
 * logic to {@link ItemCatalogService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6, 6.1);
 * the service re-checks the capability and Postgres RLS enforces tenant scope.
 */
@Controller('item-types')
export class ItemCatalogController {
  constructor(private readonly service: ItemCatalogService) {}

  /** POST /item-types — add an Item_Type to the catalog (Req 6.1). */
  @Post()
  @Roles('ADMIN')
  @HttpCode(201)
  create(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(createItemTypeSchema)) body: CreateItemType,
  ): Promise<ItemType> {
    return this.service.create(principal, body);
  }

  /** GET /item-types — list the catalog, optionally filtered by active (Req 6.1). */
  @Get()
  @Roles('ADMIN')
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(itemTypeQuerySchema)) query: ItemTypeQuery,
  ): Promise<ItemType[]> {
    return this.service.list(principal, query);
  }
}
