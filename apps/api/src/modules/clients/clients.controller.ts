import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  clientRosterQuerySchema,
  createClientSchema,
  setItemColumnsSchema,
  setScheduleSchema,
  type Client,
  type Client360,
  type ClientRosterQuery,
  type CreateClient,
  type SetItemColumns,
  type SetSchedule,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { Client360Service } from './client-360.service';
import { ClientsService } from './clients.service';

/**
 * Client management controller (design API Design rows for `clients`). Thin by
 * design — it validates input with the shared `@bls/shared` Zod schemas via
 * {@link ZodValidationPipe} and delegates all logic to {@link ClientsService}
 * and {@link Client360Service}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6); the
 * services re-check the `CLIENT_MANAGE` capability and Postgres RLS enforces the
 * tenant scope.
 */
@Controller('clients')
@Roles('ADMIN')
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly client360: Client360Service,
  ) {}

  /** POST /clients — create a client via the add-client wizard (Req 4.1). */
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(createClientSchema)) body: CreateClient,
  ): Promise<Client> {
    return this.clients.create(principal, body);
  }

  /** GET /clients?type=&active=&q= — roster search/filter (Req 4.2). */
  @Get()
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(clientRosterQuerySchema))
    query: ClientRosterQuery,
  ): Promise<Client[]> {
    return this.clients.list(principal, query);
  }

  /** PUT /clients/:id/item-columns — configure per-client item columns (Req 4.3, 6.2). */
  @Put(':id/item-columns')
  setItemColumns(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(setItemColumnsSchema)) body: SetItemColumns,
  ): Promise<{ itemTypeId: string; position: number }[]> {
    return this.clients.setItemColumns(principal, id, body);
  }

  /** PUT /clients/:id/schedule — assign exactly two recurring weekdays (Req 4.4). */
  @Put(':id/schedule')
  setSchedule(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(setScheduleSchema)) body: SetSchedule,
  ): Promise<{ weekday: number; kind: string }[]> {
    return this.clients.setSchedule(principal, id, body);
  }

  /** POST /clients/:id/deactivate — deactivate, retaining history (Req 4.6). */
  @Post(':id/deactivate')
  @HttpCode(200)
  deactivate(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<Client> {
    return this.clients.deactivate(principal, id);
  }

  /** GET /clients/:id/360 — aggregated Client 360 view (Req 4.7). */
  @Get(':id/360')
  get360(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<Client360> {
    return this.client360.get(principal, id);
  }
}
