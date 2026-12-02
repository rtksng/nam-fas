/**
 * DTOs returned by the invoices service (plain JSON-friendly objects; timestamps are ISO-8601 strings).
 * Client-safe: types only.
 */
import type { InvoiceStatus } from "@/generated/prisma/enums";

import type { InvoiceSnapshot } from "./invoices.rules";

/** Invoice row for lists (e.g. the order detail page). */
/** A row of the shop-wide invoice list (GET /invoices without `orderId`). */
export interface InvoiceListRowDto extends InvoiceSummaryDto {
  /** The order's customer, as recorded on the order. */
  customerName: string;
}

export interface InvoiceSummaryDto {
  id: string;
  invoiceNumber: string;
  orderId: string;
  orderNumber: string;
  status: InvoiceStatus;
  issuedAt: string;
  /** Indian financial year of issue, e.g. "2026-27". */
  financialYear: string;
  gstApplicable: boolean;
  taxTotal: number;
  grandTotal: number;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
}

/** Full invoice: stored totals plus the immutable snapshot everything is printed from. */
export interface InvoiceDto extends InvoiceSummaryDto {
  itemsSubtotal: number;
  discountTotal: number;
  shippingCharge: number;
  codFee: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  data: InvoiceSnapshot;
}

/** A generated PDF and its suggested file name. */
export interface PdfFile {
  bytes: Uint8Array;
  filename: string;
}
