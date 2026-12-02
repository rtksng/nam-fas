import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { Db } from "@/lib/db";
import { BusinessRuleError, ValidationError } from "@/lib/errors";
import type { RecipientAddress } from "@/lib/validation/address";
import { findStateByName } from "@/lib/validation/indian-states";
import { resolveVariantPricing } from "@/modules/products/pricing.rules";
import { shippingChargeFor, type ShopRules } from "@/modules/settings/shop-rules";

import { itemDisplayName } from "./orders.core";
import { isSellable } from "./order-workflow.rules";
import {
  computeOrderTotals,
  type ComputedOrderTotals,
  goodsTotal,
  type OrderDiscountKind,
  OrderTotalsError,
} from "./orders.rules";
import type { AddressSnapshot } from "./orders.types";

/**
 * Order line resolution: prices, costs, tax rates and names always come from the catalogue in the
 * database (never from the client), then `computeOrderTotals` produces every money field.
 */

export interface LineRequest {
  variantId: string;
  quantity: number;
}

export interface ResolvedLine {
  variantId: string;
  productId: string;
  productName: string;
  /** null for the internal default variant. */
  variantName: string | null;
  sku: string;
  hsnCode: string | null;
  quantity: number;
  sellable: boolean;
  availableStock: number;
  unitMrp: number;
  unitPrice: number;
  unitDiscount: number;
  unitCost: number;
  taxRateBps: number;
}

/**
 * Loads the requested variants with their product pricing and available stock, in request order.
 * Unknown variants are a ValidationError pointing at the offending line.
 */
export async function resolveLines(client: Db, requests: readonly LineRequest[]): Promise<ResolvedLine[]> {
  const ids = [...new Set(requests.map((request) => request.variantId))];
  const variants = ids.length
    ? await client.productVariant.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          sku: true,
          name: true,
          isDefault: true,
          status: true,
          costPrice: true,
          sellingPrice: true,
          inventory: { select: { availableQuantity: true } },
          product: {
            select: {
              id: true,
              name: true,
              status: true,
              hsnCode: true,
              costPrice: true,
              mrp: true,
              sellingPrice: true,
              discountType: true,
              discountValue: true,
              taxRateBps: true,
            },
          },
        },
      })
    : [];
  const byId = new Map(variants.map((variant) => [variant.id, variant]));

  const missing = requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => !byId.has(request.variantId));
  if (missing.length > 0) {
    throw new ValidationError(
      missing.length === 1
        ? "One of the selected items no longer exists."
        : "Some of the selected items no longer exist.",
      missing.map(({ index }) => ({ path: `items.${index}.variantId`, message: "This item no longer exists." })),
    );
  }

  return requests.map((request) => {
    const variant = byId.get(request.variantId)!;
    const pricing = resolveVariantPricing(variant.product, variant);
    return {
      variantId: variant.id,
      productId: variant.product.id,
      productName: variant.product.name,
      variantName: variant.isDefault ? null : variant.name,
      sku: variant.sku,
      hsnCode: variant.product.hsnCode,
      quantity: request.quantity,
      sellable: isSellable(variant.product.status, variant.status),
      availableStock: variant.inventory?.availableQuantity ?? 0,
      unitMrp: pricing.mrp,
      unitPrice: pricing.sellingPrice,
      unitDiscount: pricing.discountPerUnit,
      unitCost: pricing.costPrice,
      taxRateBps: pricing.taxRateBps,
    };
  });
}

/** Rejects lines whose product or variant can no longer be sold. */
export function assertLinesSellable(lines: readonly ResolvedLine[]): void {
  const unsellable = lines.filter((line) => !line.sellable);
  if (unsellable.length === 0) return;
  const names = unsellable.map((line) => `"${itemDisplayName(line.productName, line.variantName)}"`).join(", ");
  throw new BusinessRuleError(
    `${names} ${unsellable.length === 1 ? "is" : "are"} not available for sale. Remove ${unsellable.length === 1 ? "it" : "them"} from the order.`,
    { details: { items: unsellable.map((line) => ({ variantId: line.variantId, sku: line.sku })) } },
  );
}

/**
 * Computes every money field of the order. Catalogue pricing problems are BusinessRuleErrors naming
 * the item; invalid discount/shipping input is a ValidationError on that field.
 */
export function computeLineTotals(
  lines: readonly ResolvedLine[],
  options: {
    orderDiscount: { type: OrderDiscountKind; value: number };
    shippingCharge: number;
    codFee: number;
    gstApplicable: boolean;
  },
): ComputedOrderTotals {
  for (const line of lines) {
    if (
      line.unitPrice <= 0 ||
      line.unitPrice > line.unitMrp ||
      line.unitDiscount < 0 ||
      line.unitDiscount >= line.unitPrice
    ) {
      throw new BusinessRuleError(
        `The catalogue price of "${itemDisplayName(line.productName, line.variantName)}" is not valid (selling price must be positive, at most the MRP and above the discount). Fix the product pricing first.`,
      );
    }
  }
  try {
    return computeOrderTotals({
      lines: lines.map((line) => ({
        key: line.variantId,
        quantity: line.quantity,
        unitMrp: line.unitMrp,
        unitPrice: line.unitPrice,
        unitDiscount: line.unitDiscount,
        unitCost: line.unitCost,
        taxRateBps: line.taxRateBps,
      })),
      orderDiscount: options.orderDiscount,
      shippingCharge: options.shippingCharge,
      codFee: options.codFee,
      gstApplicable: options.gstApplicable,
    });
  } catch (error) {
    if (error instanceof OrderTotalsError) {
      if (error.field === "orderDiscount" || error.field === "shippingCharge" || error.field === "codFee") {
        throw new ValidationError(error.message, [{ path: error.field, message: error.message }]);
      }
      throw new BusinessRuleError(error.message);
    }
    throw error;
  }
}

/**
 * Totals with the shop rules filling in each charge that was not given: the shipping charge (free when the
 * goods come to the free-shipping amount) and, on a COD order, the COD fee. Prepaid orders have no fee.
 */
export function priceWithShopRules(
  lines: readonly ResolvedLine[],
  options: {
    orderDiscount: { type: OrderDiscountKind; value: number };
    shippingCharge?: number;
    paymentMode: "PREPAID" | "COD";
    codFee?: number;
    gstApplicable: boolean;
  },
  rules: Pick<ShopRules, "codFee" | "shippingCharge" | "freeShippingFrom">,
): ComputedOrderTotals {
  const codFee = options.paymentMode === "COD" ? (options.codFee ?? rules.codFee) : 0;
  const price = (shippingCharge: number) =>
    computeLineTotals(lines, {
      orderDiscount: options.orderDiscount,
      shippingCharge,
      codFee,
      gstApplicable: options.gstApplicable,
    });
  if (options.shippingCharge !== undefined) return price(options.shippingCharge);
  const withoutShipping = price(0);
  const shippingCharge = shippingChargeFor(goodsTotal(withoutShipping), rules);
  return shippingCharge === 0 ? withoutShipping : price(shippingCharge);
}

/** An order_items row without its order id (nested `createMany` under the order). */
export type OrderItemRow = Prisma.OrderItemCreateManyOrderInput;

/** order_items rows (snapshots + computed money fields), in line order. */
export function buildItemRows(lines: readonly ResolvedLine[], totals: ComputedOrderTotals): OrderItemRow[] {
  return lines.map((line, index) => {
    const computed = totals.lines[index];
    if (!computed || computed.key !== line.variantId) throw new Error("Order totals do not match the order lines.");
    return {
      productId: line.productId,
      variantId: line.variantId,
      productName: line.productName,
      variantName: line.variantName,
      sku: line.sku,
      hsnCode: line.hsnCode,
      quantity: computed.quantity,
      unitMrp: computed.unitMrp,
      unitPrice: computed.unitPrice,
      unitDiscount: computed.unitDiscount,
      unitFinalPrice: computed.unitFinalPrice,
      unitCost: computed.unitCost,
      lineSubtotal: computed.lineSubtotal,
      orderDiscountShare: computed.orderDiscountShare,
      lineTotal: computed.lineTotal,
      taxRateBps: computed.taxRateBps,
      taxableValue: computed.taxableValue,
      taxAmount: computed.taxAmount,
    };
  });
}

/** Order header money fields from computed totals. */
export function totalsToOrderFields(totals: ComputedOrderTotals) {
  return {
    itemsSubtotal: totals.itemsSubtotal,
    orderDiscountType: totals.orderDiscountType,
    orderDiscountValue: totals.orderDiscountValue,
    orderDiscountAmount: totals.orderDiscountAmount,
    shippingCharge: totals.shippingCharge,
    codFee: totals.codFee,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    totalCost: totals.totalCost,
  };
}

/** Address snapshot stored on the order (Indian state names normalized to their official spelling). */
export function toAddressSnapshot(address: RecipientAddress): AddressSnapshot {
  const isIndia = address.country.trim().toLowerCase() === "india";
  const state = isIndia ? (findStateByName(address.state)?.name ?? address.state) : address.state;
  return {
    name: address.name,
    phone: address.phone,
    line1: address.line1,
    ...(address.line2 ? { line2: address.line2 } : {}),
    ...(address.landmark ? { landmark: address.landmark } : {}),
    city: address.city,
    state,
    pincode: address.pincode,
    country: isIndia ? "India" : address.country,
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Reads an address snapshot from the JSON column (defensive against malformed legacy data). */
export function parseAddressSnapshot(value: Prisma.JsonValue | null): AddressSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const line2 = text(record.line2);
  const landmark = text(record.landmark);
  return {
    name: text(record.name),
    phone: text(record.phone),
    line1: text(record.line1),
    ...(line2 ? { line2 } : {}),
    ...(landmark ? { landmark } : {}),
    city: text(record.city),
    state: text(record.state),
    pincode: text(record.pincode),
    country: text(record.country) || "India",
  };
}

/** Canonical JSON of an address snapshot (for change detection). */
export function addressKey(address: AddressSnapshot | null): string {
  if (!address) return "null";
  return JSON.stringify([
    address.name,
    address.phone,
    address.line1,
    address.line2 ?? "",
    address.landmark ?? "",
    address.city,
    address.state,
    address.pincode,
    address.country,
  ]);
}
