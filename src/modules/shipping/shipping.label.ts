import "server-only";

import { formatDate } from "@/lib/datetime";
import { createPdf, FONT, formatPdfMoney, renderPdf, sanitizePdfText } from "@/lib/pdf";
import { formatAddressLines, type PostalAddress, type RecipientAddress } from "@/lib/validation/address";
import { formatPhone } from "@/lib/validation/phone";

export interface ManualLabelData {
  courierName: string;
  awbNumber: string | null;
  orderNumber: string;
  paymentMode: "PREPAID" | "COD";
  codAmount: number;
  weightGrams: number;
  dimensionsCm: [number, number, number];
  createdAt: Date;
  timeZone: string;
  shipTo: RecipientAddress;
  from: { shopName: string; phone: string | null; address: PostalAddress | null };
}

/** 4×6 inch shipping label for manually booked shipments (couriers' own labels are used for API bookings). */
export async function renderManualShippingLabel(data: ManualLabelData): Promise<Uint8Array> {
  const doc = createPdf({ size: [288, 432], margin: 16, title: `Label ${data.orderNumber}` });
  const width = 288 - 32;

  doc.font(FONT.bold).fontSize(13).text(sanitizePdfText(data.courierName), { width });
  doc
    .font(FONT.regular)
    .fontSize(8)
    .text(`Order ${sanitizePdfText(data.orderNumber)}  |  ${formatDate(data.createdAt, data.timeZone)}`, { width });
  doc.moveDown(0.4);
  doc
    .font(FONT.bold)
    .fontSize(16)
    .text(data.awbNumber ? `AWB ${sanitizePdfText(data.awbNumber)}` : "AWB: ____________", { width });

  doc.moveDown(0.5);
  const boxTop = doc.y;
  doc.rect(16, boxTop, width, 28).fillAndStroke(data.paymentMode === "COD" ? "#000000" : "#ffffff", "#000000");
  doc
    .fillColor(data.paymentMode === "COD" ? "#ffffff" : "#000000")
    .font(FONT.bold)
    .fontSize(14)
    .text(
      data.paymentMode === "COD" ? `COD - COLLECT ${formatPdfMoney(data.codAmount)}` : "PREPAID - DO NOT COLLECT CASH",
      20,
      boxTop + 8,
      {
        width: width - 8,
        align: "center",
      },
    );
  doc.fillColor("#000000");
  doc.y = boxTop + 36;
  doc.x = 16;

  doc.font(FONT.bold).fontSize(9).text("SHIP TO", { width });
  doc.font(FONT.bold).fontSize(12).text(sanitizePdfText(data.shipTo.name), { width });
  doc.font(FONT.regular).fontSize(10);
  for (const line of formatAddressLines(data.shipTo)) doc.text(sanitizePdfText(line), { width });
  doc.font(FONT.bold).text(`Phone: ${formatPhone(data.shipTo.phone)}`, { width });

  doc.moveDown(0.6);
  doc
    .moveTo(16, doc.y)
    .lineTo(16 + width, doc.y)
    .stroke("#999999");
  doc.moveDown(0.4);

  doc.font(FONT.bold).fontSize(8).text("FROM / RETURN TO", { width });
  doc.font(FONT.regular).fontSize(8).text(sanitizePdfText(data.from.shopName), { width });
  for (const line of formatAddressLines(data.from.address)) doc.text(sanitizePdfText(line), { width });
  if (data.from.phone) doc.text(`Phone: ${formatPhone(data.from.phone)}`, { width });

  doc.moveDown(0.6);
  const [length, widthCm, height] = data.dimensionsCm;
  doc
    .font(FONT.regular)
    .fontSize(8)
    .text(`Weight: ${(data.weightGrams / 1000).toFixed(2)} kg   Dimensions: ${length} x ${widthCm} x ${height} cm`, {
      width,
    });

  return renderPdf(doc);
}
