import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { ConflictError, NotFoundError } from "@/lib/errors";

/**
 * Product primitives that run inside the caller's transaction (see docs/architecture.md).
 * Row locks follow one order everywhere: product row → variant row → inventory row(s).
 */

export interface SkuAvailabilityOptions {
  /** The product whose own SKU is being set: its row and its internal default variant are ignored. */
  productId?: string;
  /** The variant whose SKU is being set: its own row is ignored. */
  variantId?: string;
}

/** 409 for a SKU that is already taken, with a `sku` field issue for the form. */
export function skuConflictError(sku: string, ownerProductCode: string | null): ConflictError {
  const owner = ownerProductCode ? `product ${ownerProductCode}` : "another product";
  const message = `The SKU "${sku}" is already used by ${owner}. Choose a different SKU.`;
  return new ConflictError(message, { details: { issues: [{ path: "sku", message }] } });
}

/**
 * Ensures `sku` is not used by any product (products.sku) or variant (product_variants.sku), except the
 * records being changed (a product shares its SKU with its own internal default variant).
 * Takes a transaction-scoped advisory lock on the SKU first, so concurrent writers of the same SKU in
 * either table are serialized and the check cannot race. Throws ConflictError (409) with a `sku` issue.
 */
export async function assertSkuAvailable(tx: Tx, sku: string, options: SkuAvailabilityOptions = {}): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`products.sku:${sku}`}, 0))`;
  const owner = await findSkuOwner(tx, sku, options);
  if (owner) throw skuConflictError(sku, owner);
}

/**
 * Product code of the product using `sku` (its own SKU or one of its variants'), ignoring the records
 * being changed; null when the SKU is free. Takes no lock (see assertSkuAvailable).
 */
export async function findSkuOwner(
  client: Db,
  sku: string,
  options: SkuAvailabilityOptions = {},
): Promise<string | null> {
  const { productId, variantId } = options;
  const rows = await client.$queryRaw<{ product_code: string }[]>`
    SELECT p.product_code
      FROM products p
     WHERE p.sku = ${sku}
       ${productId ? Prisma.sql`AND p.id <> ${productId}::uuid` : Prisma.empty}
    UNION ALL
    SELECT p.product_code
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
     WHERE v.sku = ${sku}
       ${variantId ? Prisma.sql`AND v.id <> ${variantId}::uuid` : Prisma.empty}
       ${productId ? Prisma.sql`AND v.default_for_product_id IS DISTINCT FROM ${productId}::uuid` : Prisma.empty}
     LIMIT 1`;
  return rows[0]?.product_code ?? null;
}

/**
 * Locks a product row for the rest of the transaction (FOR NO KEY UPDATE: blocks other product,
 * variant and image writers of the same product, but not inserts that merely reference it).
 */
export async function lockProductRow(tx: Tx, productId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM products WHERE id = ${productId}::uuid FOR NO KEY UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Product");
}

/** Locks a variant row of the given product (FOR NO KEY UPDATE). Lock the product row first. */
export async function lockVariantRow(tx: Tx, productId: string, variantId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM product_variants
     WHERE id = ${variantId}::uuid AND product_id = ${productId}::uuid
       FOR NO KEY UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Variant");
}
