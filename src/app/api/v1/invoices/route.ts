import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse, ok, paginated } from "@/lib/api/responses";
import { issueInvoiceSchema, listInvoicesQuerySchema } from "@/modules/invoices/invoices.schemas";
import { issueInvoice, listAllInvoices, listInvoices } from "@/modules/invoices/invoices.service";

/**
 * With `orderId`: that order's invoices (issued and cancelled), newest first. Without: every invoice, a
 * page at a time, with the status, date and search filters.
 */
export const GET = apiHandler({ query: listInvoicesQuerySchema }, async ({ query }) => {
  if (query.orderId) return ok(await listInvoices({ orderId: query.orderId }));
  const result = await listAllInvoices(query);
  return paginated(result.data, result.meta);
});

/** Issues the invoice of a confirmed (or later) order. Requires an Idempotency-Key. */
export const POST = apiHandler(
  { body: issueInvoiceSchema, idempotency: { scope: "invoices.issue" } },
  async ({ body, ctx, idempotency }) => idempotentResponse(await issueInvoice(body.orderId, ctx, { idempotency })),
);
