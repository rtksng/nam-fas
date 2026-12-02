import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { invoiceIdParamsSchema, invoicePdfQuerySchema } from "@/modules/invoices/invoices.schemas";
import { renderInvoicePdf } from "@/modules/invoices/invoices.service";

/** Invoice PDF generated from the immutable snapshot (`?download=1` for an attachment). */
export const GET = apiHandler(
  { document: "The invoice", params: invoiceIdParamsSchema, query: invoicePdfQuerySchema },
  async ({ params, query }) => {
    const pdf = await renderInvoicePdf(params.id);
    return fileResponse(pdf.bytes, {
      contentType: "application/pdf",
      filename: pdf.filename,
      download: query.download === true,
    });
  },
);
