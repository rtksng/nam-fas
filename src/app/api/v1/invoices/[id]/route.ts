import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { invoiceIdParamsSchema } from "@/modules/invoices/invoices.schemas";
import { getInvoice } from "@/modules/invoices/invoices.service";

/** One invoice with its stored totals and immutable snapshot. */
export const GET = apiHandler({ params: invoiceIdParamsSchema }, async ({ params }) => ok(await getInvoice(params.id)));
