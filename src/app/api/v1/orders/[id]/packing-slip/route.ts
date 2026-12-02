import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { packingSlipParamsSchema } from "@/modules/invoices/invoices.schemas";
import { renderPackingSlipPdf } from "@/modules/invoices/invoices.service";

/** Printable packing slip (no prices) for a confirmed, packed, shipped or delivered order. */
export const GET = apiHandler({ document: "The packing slip", params: packingSlipParamsSchema }, async ({ params }) => {
  const pdf = await renderPackingSlipPdf(params.id);
  return fileResponse(pdf.bytes, { contentType: "application/pdf", filename: pdf.filename });
});
