import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { customerOrderParamsSchema } from "@/modules/checkout/checkout.schemas";
import { myInvoicePdf } from "@/modules/checkout/customer-orders.service";

/** The order's issued invoice as a PDF download (404 until there is one). */
export const GET = apiHandler(
  {
    document: "Your invoice",
    auth: "customer",
    params: customerOrderParamsSchema,
    rateLimit: { limit: 30, windowSeconds: 60, store: "db", bucket: "customer-invoice" },
  },
  async ({ customer, params }) => {
    const pdf = await myInvoicePdf(customer!, params.id);
    return fileResponse(pdf.bytes, { contentType: "application/pdf", filename: pdf.filename, download: true });
  },
);
