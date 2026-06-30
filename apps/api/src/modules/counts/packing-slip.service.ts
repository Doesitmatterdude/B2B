import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  generatePackingSlip,
  parsePackingSlip,
  serializePackingSlip,
  type PackingSlip,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { TenancyService } from '../tenancy/tenancy.service';

/** Lot shape selected to build a packing slip: every item + its Stage 3 count. */
const LOT_SLIP_SELECT = {
  id: true,
  clientId: true,
  items: {
    where: { deletedAt: null },
    select: {
      itemTypeId: true,
      bagId: true,
      stage3Count: true,
      itemType: { select: { name: true } },
    },
  },
} satisfies Prisma.LotSelect;

/**
 * Packing-slip service (Requirement 10A). Generates a slip for a lot that
 * includes EVERY Lot_Item and its Stage 3 quantity (Req 10A.1), backed by the
 * pure `@bls/shared` codec whose `parse` is the exact inverse of its `serialize`
 * (Req 10A.2, Property 3).
 *
 * The structured {@link PackingSlip} is returned to API callers; the canonical
 * printable text is also exposed so a printed-then-re-read slip round-trips to
 * the same per-item quantities.
 */
@Injectable()
export class PackingSlipService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
  ) {}

  /** Generate the structured packing slip for a lot (Req 10A.1). */
  async generate(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<PackingSlip> {
    const ctx = this.tenancy.resolveContext(principal);

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_SLIP_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      return generatePackingSlip({
        lotId: lot.id,
        clientId: lot.clientId,
        generatedAt: new Date().toISOString(),
        lines: lot.items.map((item) => ({
          itemTypeId: item.itemTypeId,
          itemTypeName: item.itemType.name,
          bagId: item.bagId ?? null,
          stage3Quantity: item.stage3Count ?? 0,
        })),
      });
    });
  }

  /** Serialize a structured slip to its canonical printable text form. */
  serialize(slip: PackingSlip): string {
    return serializePackingSlip(slip);
  }

  /** Parse a serialized slip back into structured form (exact inverse). */
  parse(text: string): PackingSlip {
    return parsePackingSlip(text);
  }
}
