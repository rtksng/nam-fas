/**
 * Order form model (pure, client-safe): form values, validation and the mapping to the order API
 * payloads (create, quote, edit). Prices, totals and stock always come from the server — nothing here
 * computes an authoritative amount.
 */
import type { UseFormReturn } from "react-hook-form";
import { z } from "zod";

import { MONEY_LIMITS, QUANTITY_LIMITS } from "@/config/constants";
import { DiscountType, OrderSource, PaymentMode } from "@/generated/prisma/enums";
import { BPS_DENOMINATOR } from "@/lib/money";
import { recipientAddressSchema } from "@/lib/validation/address";
import { idSchema, positiveIntSchema } from "@/lib/validation/common";
import type {
  CustomerAddressDto,
  CustomerDetailDto,
  DuplicateCustomerMatch,
} from "@/modules/customers/customers.types";
import {
  codFeeSchema,
  newCustomerSchema,
  ORDER_NOTES_MAX,
  placedAtSchema,
  shippingChargeSchema,
  type CreateOrderInput,
  type QuoteOrderInput,
  type UpdateOrderInput,
} from "@/modules/orders/orders.schemas";
import type { AddressSnapshot, OrderDetailDto, OrderQuoteDto } from "@/modules/orders/orders.types";

export type OrderFormMode = "create" | "edit";
export type CustomerMode = "existing" | "new";

/** A customer picked for the order (from the search, a link or a duplicate match). */
export interface CustomerChoice {
  id: string;
  name: string;
  /** E.164, e.g. "+919876543210". */
  phone: string;
  email: string | null;
  /** Orders placed so far (unknown for duplicate matches). */
  orderCount?: number;
}

/** What the order form shows for a line; never sent to the API (the server re-prices every line). */
export interface OrderLineInfo {
  productName: string;
  variantName: string | null;
  sku: string;
  thumbnailUrl: string | null;
  /** Final unit price when the line was added (display hint until the quote arrives). */
  unitPrice: number | null;
  /** Available stock when the line was added (the quote has the current figure). */
  available: number | null;
}

// ───────────────────────────── Schema ─────────────────────────────

/** Address sub-form values (all text). Validated with `recipientAddressSchema` when it is used. */
const addressValuesSchema = z.object({
  name: z.string(),
  phone: z.string(),
  line1: z.string(),
  line2: z.string().optional(),
  landmark: z.string().optional(),
  city: z.string(),
  state: z.string(),
  pincode: z.string(),
  country: z.string().optional(),
});

export type AddressFormValues = z.input<typeof addressValuesSchema>;

const lineValuesSchema = z.object({
  variantId: idSchema,
  quantity: positiveIntSchema(QUANTITY_LIMITS.maxOrderLineQuantity),
  info: z.custom<OrderLineInfo>(),
});

const notesSchema = z.string().max(ORDER_NOTES_MAX, { error: `Notes can be at most ${ORDER_NOTES_MAX} characters.` });

const orderFormBaseSchema = z.object({
  customerMode: z.enum(["existing", "new"]),
  customer: z.custom<CustomerChoice>().nullable(),
  newCustomer: z.object({ name: z.string(), phone: z.string(), email: z.string() }),
  /** Set when the admin chose "Create anyway" after a duplicate-customer warning. */
  allowDuplicate: z.boolean(),
  shippingAddress: recipientAddressSchema,
  billingSameAsShipping: z.boolean(),
  billingAddress: addressValuesSchema,
  saveAddress: z.boolean(),
  items: z
    .array(lineValuesSchema)
    .min(1, { error: "Add at least one item to the order." })
    .max(QUANTITY_LIMITS.maxOrderLines, { error: `An order can have at most ${QUANTITY_LIMITS.maxOrderLines} items.` }),
  orderDiscount: z.object({
    type: z.enum(DiscountType),
    /** Basis points (PERCENTAGE) or paise (FIXED); ignored for NONE. */
    value: z.number({ error: "Enter a valid discount." }).optional(),
  }),
  shippingCharge: shippingChargeSchema,
  /**
   * Form-only: the shipping charge the form filled in from the shop rules. While the field still holds
   * it, the charge keeps following the rules; null = it does not (an existing order, or typed by hand).
   */
  shippingChargeAuto: z.number().nullable(),
  /** Paise; only used while the payment mode is COD (kept at 0 otherwise). */
  codFee: codFeeSchema,
  source: z.enum(OrderSource, { error: "Choose where the order came from." }),
  paymentMode: z.enum(PaymentMode, { error: "Choose how the customer will pay." }),
  /** UTC ISO string; empty = now (create) or unchanged (edit). */
  placedAt: z.string().nullable().optional(),
  customerNotes: notesSchema,
  internalNotes: notesSchema,
  confirm: z.boolean(),
});

export type OrderFormInput = z.input<typeof orderFormBaseSchema>;
export type OrderFormOutput = z.output<typeof orderFormBaseSchema>;
/** The `useForm()` result shared by the order form sections. */
export type OrderFormApi = UseFormReturn<OrderFormInput, unknown, OrderFormOutput>;
export type OrderDiscountValues = OrderFormInput["orderDiscount"];
export type OrderLineValues = OrderFormInput["items"][number];

function addNestedIssues(
  ctx: z.RefinementCtx,
  prefix: string,
  result: { success: true } | { success: false; error: z.ZodError },
): void {
  if (result.success) return;
  for (const issue of result.error.issues) {
    ctx.addIssue({ code: "custom", path: [prefix, ...issue.path], message: issue.message });
  }
}

function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const left = Date.parse(a);
  return Number.isFinite(left) && left === Date.parse(b);
}

export interface OrderFormSchemaOptions {
  mode: OrderFormMode;
  /** Edit mode: the order's current date (an unchanged old date is not re-validated). */
  originalPlacedAt?: string | null;
}

/**
 * Validation for the order form. Messages are written for the shop owner. The cross-field checks run
 * even when another field is still missing (`when`), so one submit reports every problem at once.
 */
export function createOrderFormSchema({ mode, originalPlacedAt }: OrderFormSchemaOptions) {
  return orderFormBaseSchema.superRefine(refineOrderForm, { when: () => true });

  function refineOrderForm(values: z.output<typeof orderFormBaseSchema>, ctx: z.RefinementCtx) {
    if (mode === "create") {
      if (values.customerMode === "existing") {
        if (!values.customer) {
          ctx.addIssue({ code: "custom", path: ["customer"], message: "Choose a customer, or add a new customer." });
        }
      } else {
        addNestedIssues(ctx, "newCustomer", newCustomerSchema.safeParse(values.newCustomer));
      }
    }

    if (!values.billingSameAsShipping) {
      addNestedIssues(ctx, "billingAddress", recipientAddressSchema.safeParse(values.billingAddress));
    }

    const seen = new Set<string>();
    (values.items ?? []).forEach((item, index) => {
      if (seen.has(item.variantId)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "variantId"],
          message: "This item is already in the order.",
        });
      }
      seen.add(item.variantId);
    });

    const { type, value } = values.orderDiscount ?? { type: "NONE", value: undefined };
    if (type !== "NONE" && (value === undefined || Number.isFinite(value))) {
      const path = ["orderDiscount", "value"];
      if (value === undefined) {
        ctx.addIssue({
          code: "custom",
          path,
          message: type === "PERCENTAGE" ? "Enter the discount percentage." : "Enter the discount amount.",
        });
      } else if (type === "PERCENTAGE" && (value <= 0 || value >= BPS_DENOMINATOR)) {
        ctx.addIssue({
          code: "custom",
          path,
          message: "A percentage discount must be more than 0% and less than 100%.",
        });
      } else if (type === "FIXED" && value <= 0) {
        ctx.addIssue({ code: "custom", path, message: "The discount must be more than ₹0." });
      } else if (type === "FIXED" && value > MONEY_LIMITS.maxOrderTotal) {
        ctx.addIssue({ code: "custom", path, message: "The discount is too large." });
      }
    }

    const placedAt = values.placedAt;
    if (placedAt && !(mode === "edit" && sameInstant(placedAt, originalPlacedAt))) {
      const result = placedAtSchema.safeParse(placedAt);
      if (!result.success) {
        ctx.addIssue({
          code: "custom",
          path: ["placedAt"],
          message: result.error.issues[0]?.message ?? "Enter a valid date and time.",
        });
      }
    }
  }
}

// ───────────────────────────── Defaults ─────────────────────────────

/** "+919876543210" → "9876543210" (easier to read and edit); other numbers are kept as they are. */
export function phoneForInput(phone: string | null | undefined): string {
  if (!phone) return "";
  const match = /^\+91([6-9]\d{9})$/.exec(phone.trim());
  return match?.[1] ?? phone;
}

/** Form values for an address from the customer's address book or an order snapshot. */
export function addressValuesFrom(address: CustomerAddressDto | AddressSnapshot): AddressFormValues {
  return {
    name: address.name,
    phone: phoneForInput(address.phone),
    line1: address.line1,
    line2: address.line2 ?? "",
    landmark: address.landmark ?? "",
    city: address.city,
    state: address.state,
    pincode: address.pincode,
    country: address.country || "India",
  };
}

/** True when any part of the address itself (not just the recipient's name and phone) is filled in. */
export function hasAddressDetails(address: Partial<AddressFormValues> | null | undefined): boolean {
  if (!address) return false;
  return [address.line1, address.line2, address.landmark, address.city, address.state, address.pincode].some((value) =>
    Boolean(value && value.trim()),
  );
}

/** Compares two address sub-forms field by field (ignoring surrounding spaces). */
export function sameAddressValues(a: Partial<AddressFormValues>, b: Partial<AddressFormValues>): boolean {
  const keys: (keyof AddressFormValues)[] = [
    "name",
    "phone",
    "line1",
    "line2",
    "landmark",
    "city",
    "state",
    "pincode",
    "country",
  ];
  return keys.every((key) => (a[key] ?? "").trim() === (b[key] ?? "").trim());
}

export function customerChoiceFromDetail(customer: CustomerDetailDto): CustomerChoice {
  return {
    id: customer.id,
    name: customer.name,
    phone: customer.phone,
    email: customer.email,
    orderCount: customer.stats.orderCount,
  };
}

export function customerChoiceFromMatch(match: DuplicateCustomerMatch): CustomerChoice {
  return { id: match.id, name: match.name, phone: match.phone, email: match.email };
}

/** Line display info for an item of an existing order. */
export function lineInfoFromOrderItem(item: OrderDetailDto["items"][number]): OrderLineInfo {
  return {
    productName: item.productName,
    variantName: item.variantName,
    sku: item.sku,
    thumbnailUrl: null,
    unitPrice: item.unitFinalPrice,
    available: null,
  };
}

/** Edit form values for an existing (pending) order. */
export function orderToFormValues(order: OrderDetailDto, emptyAddress: AddressFormValues): OrderFormInput {
  return {
    customerMode: "existing",
    customer: {
      id: order.customer.id,
      name: order.customer.name,
      phone: order.customer.phone,
      email: order.customer.email,
    },
    newCustomer: { name: "", phone: "", email: "" },
    allowDuplicate: false,
    shippingAddress: addressValuesFrom(order.shippingAddress),
    billingSameAsShipping: order.billingAddress === null,
    billingAddress: order.billingAddress ? addressValuesFrom(order.billingAddress) : { ...emptyAddress },
    saveAddress: false,
    items: order.items.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      info: lineInfoFromOrderItem(item),
    })),
    orderDiscount: {
      type: order.orderDiscountType,
      value: order.orderDiscountType === "NONE" ? undefined : order.orderDiscountValue,
    },
    shippingCharge: order.shippingCharge,
    shippingChargeAuto: null,
    codFee: order.codFee,
    source: order.source,
    paymentMode: order.paymentMode,
    placedAt: order.placedAt,
    customerNotes: order.customerNotes ?? "",
    internalNotes: order.internalNotes ?? "",
    confirm: false,
  };
}

// ───────────────────────────── Payloads ─────────────────────────────

/** The discount as the API expects it; undefined for "no discount". */
export function discountPayload(discount: OrderDiscountValues): { type: DiscountType; value: number } | undefined {
  if (discount.type === "NONE" || discount.value === undefined) return undefined;
  return { type: discount.type, value: discount.value };
}

function cleanAddress(address: AddressFormValues) {
  const parsed = recipientAddressSchema.safeParse(address);
  if (parsed.success) return parsed.data;
  return {
    ...address,
    line2: address.line2?.trim() || undefined,
    landmark: address.landmark?.trim() || undefined,
  };
}

function optionalNote(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** The COD fee the order gets: the field's value on a COD order, nothing otherwise. */
export function effectiveCodFee(values: { paymentMode?: PaymentMode | null; codFee?: number | null }): number {
  return values.paymentMode === "COD" ? (values.codFee ?? 0) : 0;
}

/** POST /orders body for validated form values (the charges shown are the charges saved). */
export function toCreateOrderPayload(values: OrderFormOutput): CreateOrderInput {
  const payload: CreateOrderInput = {
    shippingAddress: values.shippingAddress,
    saveAddress: values.saveAddress,
    items: values.items.map((item) => ({ variantId: item.variantId, quantity: item.quantity })),
    shippingCharge: values.shippingCharge,
    source: values.source,
    paymentMode: values.paymentMode,
    ...(values.paymentMode === "COD" ? { codFee: values.codFee } : {}),
    confirm: values.confirm,
  };
  if (values.customerMode === "existing" && values.customer) {
    payload.customerId = values.customer.id;
  } else {
    payload.newCustomer = {
      name: values.newCustomer.name.trim(),
      phone: values.newCustomer.phone.trim(),
      ...(values.newCustomer.email.trim() ? { email: values.newCustomer.email.trim() } : {}),
      ...(values.allowDuplicate ? { allowDuplicate: true } : {}),
    };
  }
  if (!values.billingSameAsShipping) payload.billingAddress = cleanAddress(values.billingAddress);
  const discount = discountPayload(values.orderDiscount);
  if (discount) payload.orderDiscount = discount;
  const customerNotes = optionalNote(values.customerNotes);
  if (customerNotes) payload.customerNotes = customerNotes;
  const internalNotes = optionalNote(values.internalNotes);
  if (internalNotes) payload.internalNotes = internalNotes;
  if (values.placedAt) payload.placedAt = values.placedAt;
  return payload;
}

export type QuoteBlockedReason = "no_items" | "quantity" | "discount" | "shipping" | "cod_fee";

export interface QuoteRequest {
  /** POST /orders/quote body, or null while the form cannot be priced yet. */
  payload: QuoteOrderInput | null;
  blocked: QuoteBlockedReason | null;
}

function isValidQuantity(quantity: unknown): quantity is number {
  return (
    typeof quantity === "number" &&
    Number.isSafeInteger(quantity) &&
    quantity >= 1 &&
    quantity <= QUANTITY_LIMITS.maxOrderLineQuantity
  );
}

/**
 * Quote request for the live totals. Incomplete input (no items, an empty quantity, a half-typed
 * discount or shipping charge) blocks the request instead of pricing something the admin did not mean.
 */
export function toQuoteRequest(values: {
  items: readonly { variantId: string; quantity?: number | null }[] | undefined;
  orderDiscount: { type: DiscountType; value?: number | null } | undefined;
  shippingCharge: number | null | undefined;
  paymentMode?: PaymentMode | null;
  codFee?: number | null;
}): QuoteRequest {
  const items = values.items ?? [];
  if (items.length === 0) return { payload: null, blocked: "no_items" };
  if (!items.every((item) => item.variantId && isValidQuantity(item.quantity)))
    return { payload: null, blocked: "quantity" };

  const shipping = values.shippingCharge;
  if (
    typeof shipping !== "number" ||
    !Number.isSafeInteger(shipping) ||
    shipping < 0 ||
    shipping > MONEY_LIMITS.maxShippingCharge
  ) {
    return { payload: null, blocked: "shipping" };
  }

  const payload: QuoteOrderInput = {
    items: items.map((item) => ({ variantId: item.variantId, quantity: item.quantity as number })),
    shippingCharge: shipping,
  };
  if (values.paymentMode === "COD") {
    const fee = values.codFee;
    if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0 || fee > MONEY_LIMITS.maxCodFee) {
      return { payload: null, blocked: "cod_fee" };
    }
    payload.paymentMode = "COD";
    payload.codFee = fee;
  }
  const discount = values.orderDiscount ?? { type: "NONE" as const };
  if (discount.type !== "NONE") {
    const value = discount.value;
    const valid =
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value > 0 &&
      (discount.type === "FIXED" ? value <= MONEY_LIMITS.maxOrderTotal : value < BPS_DENOMINATOR);
    if (!valid) return { payload: null, blocked: "discount" };
    payload.orderDiscount = { type: discount.type, value };
  }
  return { payload, blocked: null };
}

function itemsKey(items: readonly { variantId: string; quantity?: number | null }[]): string {
  return items
    .map((item) => `${item.variantId}:${item.quantity ?? ""}`)
    .sort()
    .join("|");
}

function snapshotKey(address: Partial<AddressSnapshot> | null | undefined): string {
  if (!address) return "null";
  return JSON.stringify([
    address.name ?? "",
    address.phone ?? "",
    address.line1 ?? "",
    address.line2 ?? "",
    address.landmark ?? "",
    address.city ?? "",
    address.state ?? "",
    address.pincode ?? "",
    address.country ?? "",
  ]);
}

/**
 * True when the items, discount, shipping charge or COD fee differ from the order (the server then
 * re-prices). Switching between prepaid and COD changes the fee.
 */
export function pricingChanged(
  order: Pick<OrderDetailDto, "items" | "orderDiscountType" | "orderDiscountValue" | "shippingCharge" | "codFee">,
  values: {
    items: readonly { variantId: string; quantity?: number | null }[] | undefined;
    orderDiscount: { type: DiscountType; value?: number | null } | undefined;
    shippingCharge: number | null | undefined;
    paymentMode?: PaymentMode | null;
    codFee?: number | null;
  },
): boolean {
  if (itemsKey(values.items ?? []) !== itemsKey(order.items)) return true;
  const type = values.orderDiscount?.type ?? "NONE";
  const value = type === "NONE" ? 0 : (values.orderDiscount?.value ?? null);
  if (type !== order.orderDiscountType || value !== order.orderDiscountValue) return true;
  if (effectiveCodFee(values) !== order.codFee) return true;
  return values.shippingCharge !== order.shippingCharge;
}

/**
 * PATCH /orders/{id} body with only the fields that differ from the order (an empty object means
 * nothing changed). Addresses and notes are compared after the same normalisation the server applies.
 */
export function buildOrderPatch(order: OrderDetailDto, values: OrderFormOutput): UpdateOrderInput {
  const patch: UpdateOrderInput = {};

  if (itemsKey(values.items) !== itemsKey(order.items)) {
    patch.items = values.items.map((item) => ({ variantId: item.variantId, quantity: item.quantity }));
  }
  const discount = discountPayload(values.orderDiscount) ?? { type: "NONE" as const, value: 0 };
  if (discount.type !== order.orderDiscountType || discount.value !== order.orderDiscountValue) {
    patch.orderDiscount = discount;
  }
  if (values.shippingCharge !== order.shippingCharge) patch.shippingCharge = values.shippingCharge;
  if (values.source !== order.source) patch.source = values.source;
  if (values.paymentMode !== order.paymentMode) patch.paymentMode = values.paymentMode;
  const codFee = effectiveCodFee(values);
  if (codFee !== order.codFee || (values.paymentMode === "COD" && values.paymentMode !== order.paymentMode)) {
    patch.codFee = codFee;
  }
  if (values.placedAt && !sameInstant(values.placedAt, order.placedAt)) patch.placedAt = values.placedAt;

  if (snapshotKey(values.shippingAddress) !== snapshotKey(order.shippingAddress)) {
    patch.shippingAddress = values.shippingAddress;
  }
  const billing = values.billingSameAsShipping ? null : cleanAddress(values.billingAddress);
  if (snapshotKey(billing) !== snapshotKey(order.billingAddress)) patch.billingAddress = billing;

  const customerNotes = optionalNote(values.customerNotes) ?? null;
  if (customerNotes !== order.customerNotes) patch.customerNotes = customerNotes;
  const internalNotes = optionalNote(values.internalNotes) ?? null;
  if (internalNotes !== order.internalNotes) patch.internalNotes = internalNotes;
  return patch;
}

// ───────────────────────────── Totals display ─────────────────────────────

export interface TotalsLineView {
  variantId: string;
  quantity: number;
  unitMrp: number;
  unitPrice: number;
  unitDiscount: number;
  unitFinalPrice: number;
  lineSubtotal: number;
  /** Current available stock (quotes only). */
  availableStock: number | null;
  sellable: boolean;
}

/** Server-calculated totals shown in the order summary (from a quote or from the saved order). */
export interface TotalsView {
  lines: TotalsLineView[];
  itemsSubtotal: number;
  orderDiscountType: DiscountType;
  orderDiscountValue: number;
  orderDiscountAmount: number;
  shippingCharge: number;
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  gstApplicable: boolean;
  /** Units across all lines. */
  units: number;
  /** Product discounts already included in the line prices (informational). */
  productDiscountTotal: number;
}

function totalsView(source: Omit<TotalsView, "units" | "productDiscountTotal">): TotalsView {
  return {
    ...source,
    units: source.lines.reduce((sum, line) => sum + line.quantity, 0),
    productDiscountTotal: source.lines.reduce((sum, line) => sum + line.unitDiscount * line.quantity, 0),
  };
}

export function totalsFromQuote(quote: OrderQuoteDto): TotalsView {
  return totalsView({
    lines: quote.lines.map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      unitMrp: line.unitMrp,
      unitPrice: line.unitPrice,
      unitDiscount: line.unitDiscount,
      unitFinalPrice: line.unitFinalPrice,
      lineSubtotal: line.lineSubtotal,
      availableStock: line.availableStock,
      sellable: line.sellable,
    })),
    itemsSubtotal: quote.itemsSubtotal,
    orderDiscountType: quote.orderDiscountType,
    orderDiscountValue: quote.orderDiscountValue,
    orderDiscountAmount: quote.orderDiscountAmount,
    shippingCharge: quote.shippingCharge,
    codFee: quote.codFee,
    taxTotal: quote.taxTotal,
    grandTotal: quote.grandTotal,
    gstApplicable: quote.gstApplicable,
  });
}

export function totalsFromOrder(order: OrderDetailDto): TotalsView {
  return totalsView({
    lines: order.items.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      unitMrp: item.unitMrp,
      unitPrice: item.unitPrice,
      unitDiscount: item.unitDiscount,
      unitFinalPrice: item.unitFinalPrice,
      lineSubtotal: item.lineSubtotal,
      availableStock: null,
      sellable: true,
    })),
    itemsSubtotal: order.itemsSubtotal,
    orderDiscountType: order.orderDiscountType,
    orderDiscountValue: order.orderDiscountValue,
    orderDiscountAmount: order.orderDiscountAmount,
    shippingCharge: order.shippingCharge,
    codFee: order.codFee,
    taxTotal: order.taxTotal,
    grandTotal: order.grandTotal,
    gstApplicable: order.gstApplicable,
  });
}

// ───────────────────────────── API errors ─────────────────────────────

/** Form field for an API validation issue path (null → shown as a form-level message). */
export function mapOrderApiPath(path: string): string | null {
  if (path === "customerId") return "customer";
  if (path === "newCustomer" || path === "newCustomer.allowDuplicate") return null;
  if (path === "orderDiscount" || path === "orderDiscount.type") return "orderDiscount.value";
  if (/^items\.\d+$/.test(path)) return `${path}.quantity`;
  if (path === "billingAddress" || path === "shippingAddress") return null;
  return path;
}

export interface StockShortageView {
  variantId: string;
  sku?: string;
  name?: string;
  requested: number;
  available: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `details.shortages` of an INSUFFICIENT_STOCK error. */
export function shortagesFromDetails(details: unknown): StockShortageView[] {
  if (!isRecord(details) || !Array.isArray(details.shortages)) return [];
  return details.shortages.flatMap((entry): StockShortageView[] => {
    if (!isRecord(entry) || typeof entry.variantId !== "string") return [];
    if (typeof entry.requested !== "number" || typeof entry.available !== "number") return [];
    return [
      {
        variantId: entry.variantId,
        sku: typeof entry.sku === "string" ? entry.sku : undefined,
        name: typeof entry.name === "string" ? entry.name : undefined,
        requested: entry.requested,
        available: Math.max(0, entry.available),
      },
    ];
  });
}

/** `details.matches` of a DUPLICATE_CUSTOMER error. */
export function duplicateMatchesFromDetails(details: unknown): DuplicateCustomerMatch[] {
  if (!isRecord(details) || !Array.isArray(details.matches)) return [];
  return details.matches.flatMap((entry): DuplicateCustomerMatch[] => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") return [];
    const matchedOn = Array.isArray(entry.matchedOn)
      ? entry.matchedOn.filter((field): field is "phone" | "email" => field === "phone" || field === "email")
      : [];
    return [
      {
        id: entry.id,
        name: entry.name,
        phone: typeof entry.phone === "string" ? entry.phone : "",
        email: typeof entry.email === "string" ? entry.email : null,
        matchedOn,
      },
    ];
  });
}

/** "Only 2 available (3 ordered)." */
export function shortageMessage(shortage: Pick<StockShortageView, "requested" | "available">): string {
  if (shortage.available <= 0) return `Out of stock (${shortage.requested} ordered).`;
  return `Only ${shortage.available} available (${shortage.requested} ordered).`;
}

/** "Banarasi silk saree — Red" (the internal default variant has no name). */
export function lineTitle(productName: string, variantName: string | null | undefined): string {
  return variantName ? `${productName} — ${variantName}` : productName;
}
