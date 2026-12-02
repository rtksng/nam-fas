import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { cancelInvoiceSchema, invoiceIdParamsSchema } from "@/modules/invoices/invoices.schemas";
import { cancelInvoice } from "@/modules/invoices/invoices.service";

/** Cancels an issued invoice (the number is never reused; a new invoice can then be issued). */
export const POST = apiHandler(
  { params: invoiceIdParamsSchema, body: cancelInvoiceSchema },
  async ({ params, body, ctx }) => ok(await cancelInvoice(params.id, body, ctx)),
);
