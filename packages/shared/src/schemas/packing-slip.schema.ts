import { z } from 'zod';
import { uuid } from './common';

/**
 * Packing-slip schema + round-trip codec (Requirement 10A).
 *
 * Round-trip guarantee (Property 3): parsing a generated slip back into this
 * structured shape yields per-item quantities exactly equal to the Stage 3 counts
 * used to generate it, including every lot item — i.e.
 * `parsePackingSlip(serializePackingSlip(generatePackingSlip(lot)))` reproduces
 * the source per-item Stage 3 quantities for every item.
 */

/** A single line on a packing slip (one lot item + its Stage 3 quantity). */
export const packingSlipLineSchema = z.object({
  itemTypeId: uuid,
  itemTypeName: z.string().min(1),
  bagId: uuid.nullish(),
  stage3Quantity: z.number().int().min(0).max(999_999),
});
export type PackingSlipLine = z.infer<typeof packingSlipLineSchema>;

/** Structured representation of a generated packing slip. */
export const packingSlipSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  generatedAt: z.string().datetime(), // UTC ISO-8601
  lines: z.array(packingSlipLineSchema).min(1),
  totalQuantity: z.number().int().min(0),
});
export type PackingSlip = z.infer<typeof packingSlipSchema>;


// ── Generate / serialize / parse round-trip codec (Req 10A.1, 10A.2) ──────────

/** Source line used to GENERATE a slip: one Lot_Item + its Stage 3 quantity. */
export interface PackingSlipSourceLine {
  itemTypeId: string;
  itemTypeName: string;
  bagId?: string | null;
  stage3Quantity: number;
}

/** Everything needed to GENERATE a packing slip for a lot (Req 10A.1). */
export interface PackingSlipSource {
  lotId: string;
  clientId: string;
  generatedAt: string; // UTC ISO-8601
  lines: PackingSlipSourceLine[];
}

/** Marker + version header so the parser can validate the slip format. */
export const PACKING_SLIP_HEADER = 'BLS-PACKING-SLIP v1';

/** Record separator between the field-encoded item lines and the trailer. */
const SECTION_SEPARATOR = '--';

/**
 * Encode a string as base64 so item names containing the field delimiter (`\t`),
 * newlines, or `--` cannot corrupt the line-oriented slip format. This is what
 * makes serialize/parse an EXACT inverse for arbitrary item names.
 */
function encodeField(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

/** Inverse of {@link encodeField}. */
function decodeField(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

/** The bag-id field token: a real uuid, or `-` for a standard (no-bag) line. */
function encodeBag(bagId: string | null): string {
  return bagId ?? '-';
}

/** Inverse of {@link encodeBag}. */
function decodeBag(token: string): string | null {
  return token === '-' ? null : token;
}

/**
 * Build the structured {@link PackingSlip} for a lot: every Lot_Item with its
 * Stage 3 quantity plus the computed total (Req 10A.1). The line order is
 * preserved so the slip is deterministic.
 */
export function generatePackingSlip(source: PackingSlipSource): PackingSlip {
  const lines = source.lines.map((line) => ({
    itemTypeId: line.itemTypeId,
    itemTypeName: line.itemTypeName,
    bagId: line.bagId ?? null,
    stage3Quantity: line.stage3Quantity,
  }));
  const totalQuantity = lines.reduce((sum, l) => sum + l.stage3Quantity, 0);
  return packingSlipSchema.parse({
    lotId: source.lotId,
    clientId: source.clientId,
    generatedAt: source.generatedAt,
    lines,
    totalQuantity,
  });
}

/**
 * Serialize a structured slip to the canonical printable text form. Each item
 * line is `itemTypeId \t bag \t qty \t base64(name)`, framed by a header,
 * metadata, and a trailing total — a deterministic, exactly-invertible encoding.
 */
export function serializePackingSlip(slip: PackingSlip): string {
  const out: string[] = [
    PACKING_SLIP_HEADER,
    `LOT\t${slip.lotId}`,
    `CLIENT\t${slip.clientId}`,
    `GENERATED\t${slip.generatedAt}`,
    `ITEMS\t${slip.lines.length}`,
    SECTION_SEPARATOR,
  ];
  for (const line of slip.lines) {
    out.push(
      [
        line.itemTypeId,
        encodeBag(line.bagId ?? null),
        String(line.stage3Quantity),
        encodeField(line.itemTypeName),
      ].join('\t'),
    );
  }
  out.push(SECTION_SEPARATOR, `TOTAL\t${slip.totalQuantity}`);
  return out.join('\n');
}

/**
 * Parse a serialized slip back into the structured {@link PackingSlip}, the
 * EXACT inverse of {@link serializePackingSlip} (Req 10A.2). Throws on a
 * malformed slip (wrong header, bad framing, or a declared/actual item-count
 * mismatch) so a corrupted slip is never silently accepted.
 */
export function parsePackingSlip(text: string): PackingSlip {
  const rows = text.split('\n');
  if (rows[0] !== PACKING_SLIP_HEADER) {
    throw new Error('Unrecognized packing-slip header');
  }

  const meta = new Map<string, string>();
  let cursor = 1;
  for (; cursor < rows.length; cursor += 1) {
    if (rows[cursor] === SECTION_SEPARATOR) {
      cursor += 1;
      break;
    }
    const tab = rows[cursor].indexOf('\t');
    if (tab > 0) meta.set(rows[cursor].slice(0, tab), rows[cursor].slice(tab + 1));
  }

  const lines: PackingSlipLine[] = [];
  for (; cursor < rows.length; cursor += 1) {
    if (rows[cursor] === SECTION_SEPARATOR) {
      cursor += 1;
      break;
    }
    const [itemTypeId, bagToken, qty, name] = rows[cursor].split('\t');
    lines.push({
      itemTypeId,
      itemTypeName: decodeField(name ?? ''),
      bagId: decodeBag(bagToken),
      stage3Quantity: Number(qty),
    });
  }

  const declared = Number(meta.get('ITEMS'));
  if (Number.isFinite(declared) && declared !== lines.length) {
    throw new Error('Packing-slip item-count mismatch');
  }

  const total = rows[cursor]?.startsWith('TOTAL\t')
    ? Number(rows[cursor].slice('TOTAL\t'.length))
    : lines.reduce((sum, l) => sum + l.stage3Quantity, 0);

  return packingSlipSchema.parse({
    lotId: meta.get('LOT'),
    clientId: meta.get('CLIENT'),
    generatedAt: meta.get('GENERATED'),
    lines,
    totalQuantity: total,
  });
}
