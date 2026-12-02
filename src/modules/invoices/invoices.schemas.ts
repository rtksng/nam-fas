/**
 * Invoice and packing-slip request validation (client-safe: used by forms and route handlers).
 */
import { z } from "zod";

import {
  dateOnlySchema,
  idSchema,
  paginationQuerySchema,
  queryBooleanSchema,
  searchQuerySchema,
} from "@/lib/validation/common";

function orderIdSchema() {
  return z.uuid({ error: (issue) => (issue.input === undefined ? "orderId is required." : "Choose a valid order.") });
}

/** POST /invoices — issue the invoice of an order (Idempotency-Key required). */
export const issueInvoiceSchema = z.object({
  orderId: orderIdSchema(),
});
export type IssueInvoiceInput = z.input<typeof issueInvoiceSchema>;
export type IssueInvoice = z.output<typeof issueInvoiceSchema>;

/** POST /invoices/{id}/cancel */
export const cancelInvoiceSchema = z.object({
  reason: z
    .string({ error: "A cancellation reason is required." })
    .trim()
    .min(3, { error: "The cancellation reason must be at least 3 characters." })
    .max(500, { error: "The cancellation reason must be at most 500 characters." }),
});
export type CancelInvoiceInput = z.input<typeof cancelInvoiceSchema>;
export type CancelInvoice = z.output<typeof cancelInvoiceSchema>;

export const INVOICE_STATUS_FILTERS = ["ISSUED", "CANCELLED"] as const;

/**
 * GET /invoices: one order's invoices (`orderId`, a plain list), or every invoice a page at a time,
 * newest first, by status, issue date (business days, inclusive) and invoice number, order number or
 * customer name.
 */
export const listInvoicesQuerySchema = paginationQuerySchema
  .extend({
    orderId: z.uuid({ error: "Choose a valid order." }).optional(),
    status: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(INVOICE_STATUS_FILTERS, { error: "status must be ISSUED or CANCELLED." }).optional(),
    ),
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
    search: searchQuerySchema,
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    error: "The end date must be on or after the start date.",
    path: ["to"],
  });
export type ListInvoicesQueryInput = z.input<typeof listInvoicesQuerySchema>;
export type ListInvoicesQuery = z.output<typeof listInvoicesQuerySchema>;

/** /invoices/{id}/… */
export const invoiceIdParamsSchema = z.object({ id: idSchema });

/** GET /invoices/{id}/pdf?download=1 — attachment instead of inline. */
export const invoicePdfQuerySchema = z.object({ download: queryBooleanSchema });

/** GET /orders/{id}/packing-slip */
export const packingSlipParamsSchema = z.object({ id: idSchema });
