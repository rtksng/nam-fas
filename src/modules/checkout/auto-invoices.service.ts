import "server-only";

import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { issueInvoice } from "@/modules/invoices/invoices.service";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";
import { getSettings } from "@/modules/settings/settings.service";
import { shopRulesFrom } from "@/modules/settings/shop-rules";

import { CHECKOUT_SYSTEM_CONTEXT } from "./checkout-payments.service";

/**
 * Automatic invoices for website orders (the "invoices are issued automatically" shop rule; storefront
 * plan §6), by the admin app's checkout worker every minute: an order paid online once it is paid, a cash
 * on delivery order once it is delivered (so a refused parcel never needs a credit note). An order that
 * has had any invoice is left alone (one the owner cancelled stays cancelled). A failure is reported to
 * the owner once and not tried again by itself.
 */

const BATCH = 20;
/** Orders whose automatic invoice failed in this process (tried again only after a restart). */
const failed = ((globalThis as unknown as { __autoInvoiceFailures?: Set<string> }).__autoInvoiceFailures ??=
  new Set<string>());

export async function issueDueWebsiteInvoices(): Promise<{ issued: number; failed: number }> {
  const summary = { issued: 0, failed: 0 };
  const rules = shopRulesFrom(await getSettings());
  if (!rules.autoInvoices) return summary;
  const due = await db.order.findMany({
    where: {
      source: "WEBSITE",
      invoices: { none: {} },
      id: { notIn: [...failed] },
      OR: [
        {
          paymentMode: "PREPAID",
          paymentStatus: "PAID",
          status: { in: ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED"] },
        },
        { paymentMode: "COD", status: "DELIVERED" },
      ],
    },
    select: { id: true, orderNumber: true },
    orderBy: { placedAt: "asc" },
    take: BATCH,
  });
  for (const order of due) {
    try {
      await issueInvoice(order.id, CHECKOUT_SYSTEM_CONTEXT);
      summary.issued += 1;
    } catch (error) {
      summary.failed += 1;
      failed.add(order.id);
      logger.error("automatic invoice not issued", { orderId: order.id, error });
      await queueSecurityAlert(db, {
        kind: "AUTO_INVOICE_FAILED",
        orderNumber: order.orderNumber,
        detail: error instanceof AppError ? error.message : "Something went wrong while making the invoice.",
        eventId: `auto-invoice-${order.id}`,
      }).catch(() => undefined);
    }
  }
  if (summary.issued + summary.failed > 0) logger.info("automatic invoices", { ...summary });
  return summary;
}

/** Tests: forget the failures. */
export function resetAutoInvoiceFailuresForTesting(): void {
  failed.clear();
}
