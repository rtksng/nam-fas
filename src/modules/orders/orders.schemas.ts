/**
 * Order and return input validation (client-safe: used by forms and by the API).
 * Money values are integer paise; percentage discounts are basis points. Prices are never accepted
 * from the client — the server resolves them from the catalogue.
 */
import { z } from "zod";

import { MONEY_LIMITS, QUANTITY_LIMITS } from "@/config/constants";
import {
  DiscountType,
  OrderSource,
  OrderStatus,
  PaymentMode,
  PaymentStatus,
  ReturnType,
} from "@/generated/prisma/enums";
import { BPS_DENOMINATOR } from "@/lib/money";
import { recipientAddressSchema } from "@/lib/validation/address";
import {
  dateOnlySchema,
  idSchema,
  isoDateTimeSchema,
  nullableText,
  optionalEmailSchema,
  optionalText,
  paginationQuerySchema,
  paiseSchema,
  phoneSchema,
  positiveIntSchema,
  requiredText,
  searchQuerySchema,
} from "@/lib/validation/common";

import { MANUAL_STATUS_TARGETS } from "./orders.rules";
import { validateReceiveLines } from "./returns.rules";

export const ORDER_NOTES_MAX = 2000;
export const STATUS_NOTE_MAX = 500;
/** An order date may be at most this far in the future (clock skew between devices). */
export const PLACED_AT_MAX_FUTURE_MS = 5 * 60_000;
/** An order date may be at most this far in the past (manual entry of older orders). */
export const PLACED_AT_MAX_AGE_MS = 366 * 86_400_000;

function addDuplicateIssues<T>(
  lines: readonly T[],
  key: (line: T) => string,
  field: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const value = key(line);
    if (seen.has(value)) {
      ctx.addIssue({ code: "custom", path: [index, field], message: "The same item is listed more than once." });
    }
    seen.add(value);
  });
}

/** Text that must be present (3–500 characters), e.g. cancellation and return reasons. */
export const reasonSchema = z
  .string({ error: "Enter a reason." })
  .trim()
  .min(3, { error: "Enter a reason (at least 3 characters)." })
  .max(500, { error: "The reason must be at most 500 characters." });

// ───────────── Items, discount, shipping ─────────────

export const orderItemInputSchema = z.object({
  variantId: idSchema,
  quantity: positiveIntSchema(QUANTITY_LIMITS.maxOrderLineQuantity),
});

export const orderItemsSchema = z
  .array(orderItemInputSchema, { error: "Add at least one item." })
  .min(1, { error: "Add at least one item." })
  .max(QUANTITY_LIMITS.maxOrderLines, { error: `An order can have at most ${QUANTITY_LIMITS.maxOrderLines} items.` })
  .superRefine((items, ctx) => addDuplicateIssues(items, (item) => item.variantId, "variantId", ctx));

export const orderDiscountSchema = z
  .object({
    type: z.enum(DiscountType),
    /** Basis points for PERCENTAGE, paise for FIXED, 0 for NONE. */
    value: z
      .number({ error: "Discount must be a number." })
      .int({ error: "Discount must be a whole number." })
      .min(0, { error: "Discount cannot be negative." })
      .max(MONEY_LIMITS.maxOrderTotal, { error: "Discount is too large." })
      .default(0),
  })
  .superRefine((discount, ctx) => {
    if (discount.type === "NONE" && discount.value !== 0) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Discount value must be 0 when there is no discount." });
    }
    if (discount.type === "PERCENTAGE" && (discount.value <= 0 || discount.value >= BPS_DENOMINATOR)) {
      ctx.addIssue({
        code: "custom",
        path: ["value"],
        message: "Percentage discount must be greater than 0% and less than 100%.",
      });
    }
    if (discount.type === "FIXED" && discount.value <= 0) {
      ctx.addIssue({ code: "custom", path: ["value"], message: "Discount must be greater than zero." });
    }
  });

export const shippingChargeSchema = paiseSchema({ max: MONEY_LIMITS.maxShippingCharge, label: "Shipping charge" });
export const codFeeSchema = paiseSchema({ max: MONEY_LIMITS.maxCodFee, label: "Cash on delivery fee" });

export const COD_FEE_ONLY_FOR_COD = "Only cash on delivery orders have a cash on delivery fee.";

/** A COD fee needs a COD order (checked here when both are in the request; the service checks the rest). */
function refineCodFee(value: { codFee?: number; paymentMode?: string }, ctx: z.RefinementCtx): void {
  if (
    value.codFee !== undefined &&
    value.codFee > 0 &&
    value.paymentMode !== undefined &&
    value.paymentMode !== "COD"
  ) {
    ctx.addIssue({ code: "custom", path: ["codFee"], message: COD_FEE_ONLY_FOR_COD });
  }
}

/** Order date: ISO date-time, at most 5 minutes in the future and at most 366 days in the past. */
export const placedAtSchema = isoDateTimeSchema
  .refine((date) => date.getTime() <= Date.now() + PLACED_AT_MAX_FUTURE_MS, {
    error: "The order date cannot be in the future.",
  })
  .refine((date) => date.getTime() >= Date.now() - PLACED_AT_MAX_AGE_MS, {
    error: "The order date cannot be more than a year in the past.",
  });

// ───────────── Quote & create ─────────────

/**
 * POST /orders/quote — server-calculated totals preview. Omitted charges follow the shop rules: the
 * shipping charge (free from the free-shipping amount) and, for COD, the COD fee.
 */
export const quoteOrderSchema = z
  .object({
    items: orderItemsSchema,
    orderDiscount: orderDiscountSchema.optional(),
    /** Paise; defaults to the shop rules. */
    shippingCharge: shippingChargeSchema.optional(),
    /** Defaults to PREPAID (no COD fee). */
    paymentMode: z.enum(PaymentMode).optional(),
    /** Paise, COD only; defaults to the shop rules COD fee. */
    codFee: codFeeSchema.optional(),
  })
  .superRefine(refineCodFee);

export const newCustomerSchema = z.object({
  name: requiredText(120, "Customer name"),
  phone: phoneSchema,
  email: optionalEmailSchema,
  /** Create the customer even if another customer has the same phone number or email. */
  allowDuplicate: z.boolean().default(false),
});

export const createOrderSchema = z
  .object({
    customerId: idSchema.optional(),
    newCustomer: newCustomerSchema.optional(),
    shippingAddress: recipientAddressSchema,
    /** null/omitted = same as the shipping address. */
    billingAddress: recipientAddressSchema.nullable().optional(),
    /** Also store the shipping address on the customer. */
    saveAddress: z.boolean().default(false),
    items: orderItemsSchema,
    orderDiscount: orderDiscountSchema.optional(),
    /** Paise; defaults to the shop rules (free from the free-shipping amount). */
    shippingCharge: shippingChargeSchema.optional(),
    source: z.enum(OrderSource, { error: "Select the order source." }),
    paymentMode: z.enum(PaymentMode, { error: "Select the payment mode." }),
    /** Paise, COD only; defaults to the shop rules COD fee for COD orders. */
    codFee: codFeeSchema.optional(),
    customerNotes: optionalText(ORDER_NOTES_MAX),
    internalNotes: optionalText(ORDER_NOTES_MAX),
    placedAt: placedAtSchema.optional(),
    /** Create and confirm (reserve stock) atomically. */
    confirm: z.boolean().default(false),
  })
  .superRefine((order, ctx) => {
    refineCodFee(order, ctx);
    if (Boolean(order.customerId) === Boolean(order.newCustomer)) {
      ctx.addIssue({
        code: "custom",
        path: ["customerId"],
        message: order.customerId
          ? "Choose an existing customer or enter a new customer, not both."
          : "Choose an existing customer or enter a new customer.",
      });
    }
  });

// ───────────── Update ─────────────

/**
 * PATCH /orders/{id}. Which fields may change depends on the order status (validated on the server):
 * PENDING — everything; CONFIRMED/PACKED — addresses and notes; later — internal notes only.
 * `null` clears a note; `billingAddress: null` means "same as shipping".
 */
export const updateOrderSchema = z
  .object({
    items: orderItemsSchema.optional(),
    orderDiscount: orderDiscountSchema.optional(),
    shippingCharge: shippingChargeSchema.optional(),
    source: z.enum(OrderSource).optional(),
    paymentMode: z.enum(PaymentMode).optional(),
    /** Paise. Switching to COD without it applies the shop rules fee; switching to prepaid clears it. */
    codFee: codFeeSchema.optional(),
    placedAt: placedAtSchema.optional(),
    shippingAddress: recipientAddressSchema.optional(),
    billingAddress: recipientAddressSchema.nullable().optional(),
    customerNotes: nullableText(ORDER_NOTES_MAX),
    internalNotes: nullableText(ORDER_NOTES_MAX),
  })
  .refine((update) => Object.values(update).some((value) => value !== undefined), { error: "Nothing to update." })
  .superRefine(refineCodFee);

// ───────────── Status ─────────────

/** POST /orders/{id}/status. RETURNED is reached only through returns. */
export const orderStatusChangeSchema = z
  .object({
    status: z.enum(MANUAL_STATUS_TARGETS, { error: "Choose a valid status." }),
    note: optionalText(STATUS_NOTE_MAX),
    /** Required for CANCELLED (3–500 characters). */
    reason: optionalText(500),
  })
  .superRefine((change, ctx) => {
    if (change.status === "CANCELLED" && (!change.reason || change.reason.length < 3)) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "Enter a cancellation reason (at least 3 characters).",
      });
    }
  });

// ───────────── List ─────────────

export const ORDER_SORTS = ["placed_desc", "placed_asc", "total_desc"] as const;
export type OrderSort = (typeof ORDER_SORTS)[number];

/** Query-string enum filter; an empty value means "no filter". */
function queryEnum<T extends Readonly<Record<string, string>>>(values: T) {
  return z.preprocess((value) => (value === "" ? undefined : value), z.enum(values).optional());
}

export const listOrdersQuerySchema = paginationQuerySchema
  .extend({
    search: searchQuerySchema,
    status: queryEnum(OrderStatus),
    paymentStatus: queryEnum(PaymentStatus),
    source: queryEnum(OrderSource),
    customerId: z.preprocess((value) => (value === "" ? undefined : value), idSchema.optional()),
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
    sort: z.enum(ORDER_SORTS).default("placed_desc"),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    error: "The end date must be on or after the start date.",
    path: ["to"],
  });

// ───────────── Returns ─────────────

export const returnItemInputSchema = z.object({
  orderItemId: idSchema,
  quantity: positiveIntSchema(QUANTITY_LIMITS.maxOrderLineQuantity),
});

const inspectedQuantitySchema = z
  .number({ error: "Quantity must be a number." })
  .int({ error: "Quantity must be a whole number." })
  .min(0, { error: "Quantity cannot be negative." })
  .max(QUANTITY_LIMITS.maxOrderLineQuantity, { error: "Quantity is too large." });

export const receiveItemInputSchema = z.object({
  orderItemId: idSchema,
  /** Units in sellable condition (back to available stock). */
  restockedQuantity: inspectedQuantitySchema,
  /** Units recorded as damaged (never sellable). */
  damagedQuantity: inspectedQuantitySchema,
});

const receiveItemsSchema = z
  .array(receiveItemInputSchema)
  .min(1, { error: "Record the inspection result for every returned item." })
  .max(QUANTITY_LIMITS.maxOrderLines)
  .superRefine((items, ctx) => addDuplicateIssues(items, (item) => item.orderItemId, "orderItemId", ctx));

/** POST /orders/{id}/returns */
export const createReturnSchema = z
  .object({
    type: z.enum(ReturnType, { error: "Choose the return type." }),
    reason: reasonSchema,
    items: z
      .array(returnItemInputSchema)
      .min(1, { error: "Select at least one item to return." })
      .max(QUANTITY_LIMITS.maxOrderLines)
      .superRefine((items, ctx) => addDuplicateIssues(items, (item) => item.orderItemId, "orderItemId", ctx)),
    shipmentId: idSchema.optional(),
    notes: optionalText(ORDER_NOTES_MAX),
    /** Record the inspection immediately (the return is created as RECEIVED). */
    receive: z.object({ items: receiveItemsSchema }).optional(),
  })
  .superRefine((input, ctx) => {
    if (!input.receive) return;
    for (const issue of validateReceiveLines(input.items, input.receive.items)) {
      ctx.addIssue({
        code: "custom",
        path: issue.index === undefined ? ["receive", "items"] : ["receive", "items", issue.index],
        message: issue.message,
      });
    }
  });

/** POST /orders/{id}/returns/{returnId}/receive */
export const receiveReturnSchema = z.object({
  items: receiveItemsSchema,
  notes: optionalText(ORDER_NOTES_MAX),
});

/** POST /orders/{id}/returns/{returnId}/cancel */
export const cancelReturnSchema = z.object({
  reason: reasonSchema,
});

// ───────────── Route params ─────────────

export const orderIdParamsSchema = z.object({ id: idSchema });
export const orderReturnParamsSchema = z.object({ id: idSchema, returnId: idSchema });

// ───────────── Types ─────────────

export type QuoteOrderInput = z.input<typeof quoteOrderSchema>;
export type QuoteOrder = z.output<typeof quoteOrderSchema>;
export type CreateOrderInput = z.input<typeof createOrderSchema>;
export type CreateOrder = z.output<typeof createOrderSchema>;
export type UpdateOrderInput = z.input<typeof updateOrderSchema>;
export type UpdateOrder = z.output<typeof updateOrderSchema>;
export type OrderStatusChangeInput = z.input<typeof orderStatusChangeSchema>;
export type OrderStatusChange = z.output<typeof orderStatusChangeSchema>;
export type ListOrdersQueryInput = z.input<typeof listOrdersQuerySchema>;
export type ListOrdersQuery = z.output<typeof listOrdersQuerySchema>;
export type OrderItemInput = z.output<typeof orderItemInputSchema>;
export type OrderDiscountInput = z.output<typeof orderDiscountSchema>;
export type CreateReturnInput = z.input<typeof createReturnSchema>;
export type CreateReturn = z.output<typeof createReturnSchema>;
export type ReceiveReturnInput = z.input<typeof receiveReturnSchema>;
export type ReceiveReturn = z.output<typeof receiveReturnSchema>;
export type CancelReturnInput = z.input<typeof cancelReturnSchema>;
export type CancelReturn = z.output<typeof cancelReturnSchema>;
