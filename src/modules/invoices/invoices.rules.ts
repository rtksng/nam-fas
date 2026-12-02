/**
 * Invoice rules (pure, client-safe): which orders can be invoiced or packed, gap-free invoice numbering
 * per Indian financial year, the immutable invoice snapshot with its GST split, and amounts in words.
 * See project.md §13 and docs/architecture.md (Money, discounts and tax).
 *
 * An invoice is built ONLY from the order's own snapshots (order-time names, prices, discounts and tax)
 * plus the business settings at issue time — never re-priced from the catalogue.
 */
import { financialYear, toZonedDateOnly } from "@/lib/datetime";
import { findStateByName } from "@/lib/validation/indian-states";
import type { OrderStatusValue } from "@/modules/orders/orders.rules";

export const INVOICE_SNAPSHOT_VERSION = 1;

/** GST rules (CGST Rule 46(b)) limit invoice numbers to 16 characters. */
export const INVOICE_NUMBER_MAX_LENGTH = 16;
/** Minimum digits of the running number (INV/2627/00001). */
export const INVOICE_SEQUENCE_DIGITS = 5;

export const INVOICE_TITLES = { tax: "TAX INVOICE", plain: "INVOICE" } as const;
export type InvoiceTitle = (typeof INVOICE_TITLES)[keyof typeof INVOICE_TITLES];

export type InvoiceSupplyType = "INTRA_STATE" | "INTER_STATE";

/** Order statuses that may be invoiced and that have a packing slip. */
export const INVOICEABLE_ORDER_STATUSES = ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED"] as const;
export type InvoiceableOrderStatus = (typeof INVOICEABLE_ORDER_STATUSES)[number];

export const PRICES_INCLUDE_GST_NOTE = "Prices are inclusive of GST.";

/** A rule violation in invoice data; the message is safe to show to the shop owner. */
export class InvoiceRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceRuleError";
  }
}

// ───────────── Snapshot types (type aliases so they are assignable to Prisma JSON input) ─────────────

/** Postal address (seller). */
export type InvoicePostalAddress = {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
};

/** Recipient address (bill-to / ship-to), copied from the order snapshot. */
export type InvoiceRecipientAddress = InvoicePostalAddress & {
  name: string;
  phone: string;
};

export type InvoiceSeller = {
  shopName: string;
  address: InvoicePostalAddress | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  /** Business state (GSTIN state code first, then the business address). */
  state: string | null;
  /** GST state code of `state`, e.g. "29". */
  stateCode: string | null;
};

export type InvoiceBuyer = {
  /** Order-time customer snapshot. */
  name: string;
  phone: string;
  email: string | null;
  /** The order's billing address, or a copy of the shipping address when it has none. */
  billingAddress: InvoiceRecipientAddress;
  shippingAddress: InvoiceRecipientAddress;
};

export type InvoiceLine = {
  /** Product name, plus " - " and the variant name for named variants. */
  description: string;
  sku: string;
  hsnCode: string | null;
  quantity: number;
  /** Final unit price (after the product discount), GST-inclusive. */
  unitPrice: number;
  /** Share of the order discount allocated to this line. */
  discount: number;
  /** Line value excluding GST (= total when GST does not apply). */
  taxableValue: number;
  /** 0 when GST does not apply. */
  taxRateBps: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** cgst + sgst + igst. */
  taxAmount: number;
  /** unitPrice × quantity − discount (GST-inclusive). */
  total: number;
};

export type InvoiceTotals = {
  itemsSubtotal: number;
  discountTotal: number;
  shippingCharge: number;
  /** Cash on delivery fee (0 on invoices issued before the fee existed; see parseInvoiceSnapshot). */
  codFee: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  taxTotal: number;
  grandTotal: number;
};

/** Everything printed on an invoice. Stored in `invoices.data` and never changed afterwards. */
export type InvoiceSnapshot = {
  version: typeof INVOICE_SNAPSHOT_VERSION;
  title: InvoiceTitle;
  invoiceNumber: string;
  /** ISO-8601 (UTC). */
  issuedAt: string;
  /** Business-local issue date, YYYY-MM-DD. */
  invoiceDate: string;
  /** Indian financial year of issue, e.g. "2026-27". */
  financialYear: string;
  /** Business time zone at issue time (used to print dates). */
  timeZone: string;
  orderNumber: string;
  /** Business-local order date, YYYY-MM-DD. */
  orderDate: string;
  seller: InvoiceSeller;
  buyer: InvoiceBuyer;
  /** State where the goods are delivered (shipping address), or "Outside India (<country>)". */
  placeOfSupply: string | null;
  placeOfSupplyStateCode: string | null;
  gstApplicable: boolean;
  /** INTRA_STATE ⇒ CGST + SGST; INTER_STATE ⇒ IGST; null when GST does not apply. */
  supplyType: InvoiceSupplyType | null;
  lines: InvoiceLine[];
  totals: InvoiceTotals;
  /** Grand total in words (Indian numbering). */
  amountInWords: string;
  notes: string[];
};

// ───────────── Order status rules ─────────────

/** True when an invoice may be issued for an order in this status. */
export function canIssueInvoice(status: OrderStatusValue): status is InvoiceableOrderStatus {
  return (INVOICEABLE_ORDER_STATUSES as readonly string[]).includes(status);
}

/** Why an invoice cannot be issued for an order in this status (null when it can). */
export function invoiceBlockedReason(status: OrderStatusValue, orderNumber: string): string | null {
  switch (status) {
    case "PENDING":
      return `Order ${orderNumber} is still pending. Confirm the order before issuing an invoice.`;
    case "AWAITING_PAYMENT":
      return `Order ${orderNumber} is waiting for the customer's online payment. An invoice can be issued once it is paid.`;
    case "CANCELLED":
      return `Order ${orderNumber} is cancelled, so no invoice can be issued for it.`;
    case "RETURNED":
      return `Order ${orderNumber} has been returned, so no new invoice can be issued for it.`;
    default:
      return null;
  }
}

/** True when a packing slip may be printed for an order in this status. */
export function canPrintPackingSlip(status: OrderStatusValue): boolean {
  return canIssueInvoice(status);
}

/** Why a packing slip cannot be printed for an order in this status (null when it can). */
export function packingSlipBlockedReason(status: OrderStatusValue, orderNumber: string): string | null {
  switch (status) {
    case "PENDING":
      return `Order ${orderNumber} is still pending. Confirm the order before printing a packing slip.`;
    case "AWAITING_PAYMENT":
      return `Order ${orderNumber} is waiting for the customer's online payment, so there is nothing to pack yet.`;
    case "CANCELLED":
      return `Order ${orderNumber} is cancelled, so there is nothing to pack.`;
    case "RETURNED":
      return `Order ${orderNumber} has been returned, so there is nothing to pack.`;
    default:
      return null;
  }
}

// ───────────── Numbering ─────────────

/** Sequence key of the invoice counter: one gap-free counter per Indian financial year. */
export function invoiceSequenceKey(financialYearLabel: string): string {
  return `invoice:${financialYearLabel}`;
}

/** Financial year, its short form and the sequence key for an invoice issued at `issuedAt`. */
export function invoiceNumberingPeriod(
  issuedAt: Date,
  timeZone: string,
): { financialYear: string; financialYearShort: string; sequenceKey: string } {
  const fy = financialYear(issuedAt, timeZone);
  return { financialYear: fy.label, financialYearShort: fy.short, sequenceKey: invoiceSequenceKey(fy.label) };
}

/**
 * PREFIX/FYSHORT/00001, e.g. "INV/2627/00001". Throws InvoiceRuleError when the number would exceed
 * the 16 characters GST allows (only possible with a 5-character prefix after 99,999 invoices a year).
 */
export function formatInvoiceNumber(prefix: string, financialYearShort: string, sequence: number): string {
  if (!/^[A-Z0-9]{1,5}$/.test(prefix)) {
    throw new InvoiceRuleError("The invoice prefix must be 1 to 5 capital letters or digits. Update it in Settings.");
  }
  if (!/^[0-9]{4}$/.test(financialYearShort)) throw new RangeError(`Invalid financial year: ${financialYearShort}`);
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError(`Invalid invoice sequence: ${sequence}`);
  const invoiceNumber = `${prefix}/${financialYearShort}/${String(sequence).padStart(INVOICE_SEQUENCE_DIGITS, "0")}`;
  if (invoiceNumber.length > INVOICE_NUMBER_MAX_LENGTH) {
    throw new InvoiceRuleError(
      `Invoice numbers may have at most ${INVOICE_NUMBER_MAX_LENGTH} characters and the prefix "${prefix}" has run out of numbers for this financial year. Choose a shorter invoice prefix in Settings.`,
    );
  }
  return invoiceNumber;
}

/** Download name of an invoice PDF: "INV/2627/00001" → "invoice-INV-2627-00001.pdf". */
export function invoicePdfFilename(invoiceNumber: string): string {
  return `invoice-${invoiceNumber.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`;
}

/** Download name of a packing slip: "packing-slip-ORD-2026-00001.pdf". */
export function packingSlipFilename(orderNumber: string): string {
  return `packing-slip-${orderNumber.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`;
}

// ───────────── GST ─────────────

/** Official spelling of an Indian state name (case-insensitive lookup); other values are trimmed. */
function canonicalStateName(name: string | null | undefined): string | null {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  return findStateByName(trimmed)?.name ?? trimmed;
}

function isIndia(country: string | null | undefined): boolean {
  const value = country?.trim().toLowerCase();
  return !value || value === "india";
}

/**
 * Place of supply for goods = where the movement of goods terminates (IGST Act s.10(1)(a)), i.e. the
 * state of the shipping address. Deliveries abroad are "Outside India (<country>)".
 */
export function placeOfSupplyOf(shippingAddress: Pick<InvoicePostalAddress, "state" | "country">): {
  placeOfSupply: string | null;
  stateCode: string | null;
  inIndia: boolean;
} {
  if (!isIndia(shippingAddress.country)) {
    return { placeOfSupply: `Outside India (${shippingAddress.country.trim()})`, stateCode: null, inIndia: false };
  }
  const state = canonicalStateName(shippingAddress.state);
  return { placeOfSupply: state, stateCode: findStateByName(state)?.code ?? null, inIndia: true };
}

/**
 * CGST + SGST when the seller's state equals the place of supply (case-insensitive, after normalising
 * the state names), otherwise IGST. Supplies outside India are inter-state.
 */
export function determineSupplyType(
  sellerState: string,
  placeOfSupply: string,
  deliveredInIndia = true,
): InvoiceSupplyType {
  if (!deliveredInIndia) return "INTER_STATE";
  const seller = canonicalStateName(sellerState)?.toLowerCase();
  const destination = canonicalStateName(placeOfSupply)?.toLowerCase();
  return seller && destination && seller === destination ? "INTRA_STATE" : "INTER_STATE";
}

/** Splits a line's GST: intra-state cgst = floor(tax / 2) and sgst = the rest; inter-state all IGST. */
export function splitGst(
  taxAmount: number,
  supplyType: InvoiceSupplyType,
): { cgst: number; sgst: number; igst: number } {
  if (supplyType === "INTRA_STATE") {
    const cgst = Math.floor(taxAmount / 2);
    return { cgst, sgst: taxAmount - cgst, igst: 0 };
  }
  return { cgst: 0, sgst: 0, igst: taxAmount };
}

// ───────────── Snapshot ─────────────

/** Order item snapshot fields an invoice line is built from. */
export interface InvoiceSourceItem {
  productName: string;
  variantName: string | null;
  sku: string;
  hsnCode: string | null;
  quantity: number;
  unitFinalPrice: number;
  orderDiscountShare: number;
  lineTotal: number;
  taxRateBps: number;
  taxableValue: number;
  taxAmount: number;
}

/** Order snapshot fields an invoice is built from (items in display order). */
export interface InvoiceSourceOrder {
  orderNumber: string;
  placedAt: Date;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  shippingAddress: InvoiceRecipientAddress;
  /** null = same as the shipping address. */
  billingAddress: InvoiceRecipientAddress | null;
  gstApplicable: boolean;
  itemsSubtotal: number;
  orderDiscountAmount: number;
  shippingCharge: number;
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  items: InvoiceSourceItem[];
}

/** Business settings at issue time. */
export interface InvoiceSourceSeller {
  shopName: string;
  address: InvoicePostalAddress | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  /** getBusinessStateName(settings). */
  state: string | null;
}

export interface BuildInvoiceSnapshotInput {
  invoiceNumber: string;
  issuedAt: Date;
  /** Business time zone (settings.timeZone). */
  timeZone: string;
  order: InvoiceSourceOrder;
  seller: InvoiceSourceSeller;
}

/** "Kanjivaram Silk - Red" (product name plus variant name for named variants). */
export function describeInvoiceItem(productName: string, variantName: string | null): string {
  return variantName ? `${productName} - ${variantName}` : productName;
}

function copyPostalAddress(address: InvoicePostalAddress): InvoicePostalAddress {
  return {
    line1: address.line1,
    ...(address.line2 ? { line2: address.line2 } : {}),
    ...(address.landmark ? { landmark: address.landmark } : {}),
    city: address.city,
    state: address.state,
    pincode: address.pincode,
    country: address.country,
  };
}

function copyRecipientAddress(address: InvoiceRecipientAddress): InvoiceRecipientAddress {
  return { name: address.name, phone: address.phone, ...copyPostalAddress(address) };
}

function assertAmount(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InvoiceRuleError(`The order's ${label} is not a valid amount, so the invoice cannot be issued.`);
  }
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Builds the immutable invoice snapshot. Lines and totals come from the order snapshot; GST is split
 * into CGST/SGST or IGST by comparing the seller's state with the place of supply. Throws
 * InvoiceRuleError when the order data is inconsistent or a tax invoice lacks the seller's state.
 * The totals satisfy the invoices CHECK constraints: grand = items − discount + shipping,
 * taxable + tax = items − discount, cgst + sgst + igst = tax.
 */
export function buildInvoiceSnapshot(input: BuildInvoiceSnapshotInput): InvoiceSnapshot {
  const { order, seller, issuedAt, timeZone } = input;
  if (order.items.length === 0) throw new InvoiceRuleError(`Order ${order.orderNumber} has no items to invoice.`);

  const gst = order.gstApplicable;
  const destination = placeOfSupplyOf(order.shippingAddress);
  const sellerState = canonicalStateName(seller.state);
  let supplyType: InvoiceSupplyType | null = null;
  if (gst) {
    if (!sellerState) {
      throw new InvoiceRuleError(
        "The business state could not be determined from the GSTIN or the business address. Check them in Settings before issuing a tax invoice.",
      );
    }
    if (destination.inIndia && !destination.placeOfSupply) {
      throw new InvoiceRuleError(
        `The shipping address of order ${order.orderNumber} has no state, so the place of supply is unknown.`,
      );
    }
    supplyType = determineSupplyType(sellerState, destination.placeOfSupply ?? "", destination.inIndia);
  }

  const lines: InvoiceLine[] = order.items.map((item) => {
    const label = `item "${describeInvoiceItem(item.productName, item.variantName)}"`;
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new InvoiceRuleError(`The quantity of ${label} is not valid, so the invoice cannot be issued.`);
    }
    for (const [value, name] of [
      [item.unitFinalPrice, "unit price"],
      [item.orderDiscountShare, "discount"],
      [item.lineTotal, "line total"],
      [item.taxableValue, "taxable value"],
      [item.taxAmount, "tax amount"],
    ] as const) {
      assertAmount(value, `${name} for ${label}`);
    }
    if (item.unitFinalPrice * item.quantity - item.orderDiscountShare !== item.lineTotal) {
      throw new InvoiceRuleError(`The amounts of ${label} do not add up, so the invoice cannot be issued.`);
    }
    // Without GST nothing is taxed: the whole line is its value and no tax is shown.
    const taxAmount = gst ? item.taxAmount : 0;
    const taxableValue = gst ? item.taxableValue : item.lineTotal;
    if (taxableValue + taxAmount !== item.lineTotal) {
      throw new InvoiceRuleError(`The tax amounts of ${label} do not add up, so the invoice cannot be issued.`);
    }
    const split = supplyType ? splitGst(taxAmount, supplyType) : { cgst: 0, sgst: 0, igst: 0 };
    return {
      description: describeInvoiceItem(item.productName, item.variantName),
      sku: item.sku,
      hsnCode: item.hsnCode,
      quantity: item.quantity,
      unitPrice: item.unitFinalPrice,
      discount: item.orderDiscountShare,
      taxableValue,
      taxRateBps: gst ? item.taxRateBps : 0,
      cgst: split.cgst,
      sgst: split.sgst,
      igst: split.igst,
      taxAmount,
      total: item.lineTotal,
    };
  });

  const itemsSubtotal = sum(lines.map((line) => line.unitPrice * line.quantity));
  const discountTotal = sum(lines.map((line) => line.discount));
  const taxTotal = sum(lines.map((line) => line.taxAmount));
  assertAmount(order.shippingCharge, "shipping charge");
  assertAmount(order.codFee, "cash on delivery fee");
  // Like the shipping charge, the COD fee carries no separate GST in the current design.
  const grandTotal = itemsSubtotal - discountTotal + order.shippingCharge + order.codFee;
  if (
    itemsSubtotal !== order.itemsSubtotal ||
    discountTotal !== order.orderDiscountAmount ||
    grandTotal !== order.grandTotal ||
    (gst && taxTotal !== order.taxTotal)
  ) {
    throw new InvoiceRuleError(
      `The totals of order ${order.orderNumber} do not match its items, so the invoice cannot be issued.`,
    );
  }

  const totals: InvoiceTotals = {
    itemsSubtotal,
    discountTotal,
    shippingCharge: order.shippingCharge,
    codFee: order.codFee,
    taxableTotal: sum(lines.map((line) => line.taxableValue)),
    cgstTotal: sum(lines.map((line) => line.cgst)),
    sgstTotal: sum(lines.map((line) => line.sgst)),
    igstTotal: sum(lines.map((line) => line.igst)),
    taxTotal,
    grandTotal,
  };

  const shippingAddress = copyRecipientAddress(order.shippingAddress);
  const { financialYear: financialYearLabel } = invoiceNumberingPeriod(issuedAt, timeZone);
  return {
    version: INVOICE_SNAPSHOT_VERSION,
    title: gst ? INVOICE_TITLES.tax : INVOICE_TITLES.plain,
    invoiceNumber: input.invoiceNumber,
    issuedAt: issuedAt.toISOString(),
    invoiceDate: toZonedDateOnly(issuedAt, timeZone),
    financialYear: financialYearLabel,
    timeZone,
    orderNumber: order.orderNumber,
    orderDate: toZonedDateOnly(order.placedAt, timeZone),
    seller: {
      shopName: seller.shopName,
      address: seller.address ? copyPostalAddress(seller.address) : null,
      phone: seller.phone,
      email: seller.email,
      gstin: seller.gstin,
      state: sellerState,
      stateCode: findStateByName(sellerState)?.code ?? null,
    },
    buyer: {
      name: order.customerName,
      phone: order.customerPhone,
      email: order.customerEmail,
      billingAddress: order.billingAddress ? copyRecipientAddress(order.billingAddress) : { ...shippingAddress },
      shippingAddress,
    },
    placeOfSupply: destination.placeOfSupply,
    placeOfSupplyStateCode: destination.stateCode,
    gstApplicable: gst,
    supplyType,
    lines,
    totals,
    amountInWords: amountInWords(grandTotal),
    notes: gst ? [PRICES_INCLUDE_GST_NOTE] : [],
  };
}

/**
 * Reads a stored snapshot (throws for unknown versions rather than printing a wrong invoice). Snapshots
 * from before the COD fee existed have no `codFee`: they had none, so it reads as 0.
 */
export function parseInvoiceSnapshot(value: unknown): InvoiceSnapshot {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as { version?: unknown }).version !== INVOICE_SNAPSHOT_VERSION
  ) {
    throw new Error("Unsupported invoice snapshot version.");
  }
  const snapshot = value as InvoiceSnapshot;
  return { ...snapshot, totals: { ...snapshot.totals, codFee: snapshot.totals.codFee ?? 0 } };
}

// ───────────── Amount in words ─────────────

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(value: number): string {
  if (value < 20) return ONES[value] ?? "";
  const ones = ONES[value % 10];
  const tens = TENS[Math.floor(value / 10)] ?? "";
  return ones ? `${tens} ${ones}` : tens;
}

function belowThousand(value: number): string {
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

/** Whole number in words with Indian grouping (crore, lakh, thousand, hundred): 1234567 → "Twelve Lakh …". */
export function numberToIndianWords(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`Expected a non-negative whole number (got ${value})`);
  if (value === 0) return "Zero";
  const crore = Math.floor(value / 10_000_000);
  const lakh = Math.floor((value % 10_000_000) / 100_000);
  const thousand = Math.floor((value % 100_000) / 1_000);
  const rest = value % 1_000;
  return [
    crore ? `${numberToIndianWords(crore)} Crore` : "",
    lakh ? `${belowHundred(lakh)} Lakh` : "",
    thousand ? `${belowHundred(thousand)} Thousand` : "",
    rest ? belowThousand(rest) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Amount in words for invoices: 123450 paise → "Rupees One Thousand Two Hundred Thirty Four and Fifty
 * Paise Only"; 0 → "Rupees Zero Only"; 50 → "Fifty Paise Only".
 */
export function amountInWords(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) {
    throw new RangeError(`amountInWords expects a non-negative whole number of paise (got ${paise})`);
  }
  const rupees = Math.floor(paise / 100);
  const fraction = paise % 100;
  if (rupees === 0 && fraction > 0) return `${belowHundred(fraction)} Paise Only`;
  const words = `Rupees ${numberToIndianWords(rupees)}`;
  return fraction > 0 ? `${words} and ${belowHundred(fraction)} Paise Only` : `${words} Only`;
}
