import "server-only";

import { getEnv } from "@/config/env";
import type { EmailStatus, EmailType, OrderStatus, ShipmentStatus } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import type { EmailAttachment } from "@/lib/email/mailer";
import type { PostalAddress } from "@/lib/validation/address";
import { renderInvoicePdf } from "@/modules/invoices/invoices.service";
import { itemDisplayName } from "@/modules/orders/orders.core";
import { parseAddressSnapshot } from "@/modules/orders/orders.lines";
import type { AddressSnapshot } from "@/modules/orders/orders.types";
import { balanceDue } from "@/modules/payments/payments.rules";
import { parseRequestItems } from "@/modules/return-requests/return-requests.rules";
import { parseSecurityAlert } from "@/modules/security-alerts/security-alerts.rules";
import { getSettings } from "@/modules/settings/settings.service";

import type { EmailAddress, EmailOrder, EmailRenderInput, EmailShipment, EmailShop } from "./notifications.templates";
import { CUSTOMER_CODE_PURPOSES, type CustomerCodePurpose } from "./notifications.types";

/**
 * Loads everything a customer email needs from the database, at send time: the shop details, the
 * order (current state), and the payment, refund, return, invoice or shipment the email is about.
 */

export interface EmailMessageRef {
  type: EmailType;
  orderId: string | null;
  payload: unknown;
}

export interface LoadedEmail {
  input: EmailRenderInput;
  /** Current state, for the "no longer worth sending" check. */
  orderStatus: OrderStatus | null;
  shipmentStatus: ShipmentStatus | null;
  attachments: EmailAttachment[];
  replyTo: string | null;
  /** Set when the record the email is about was undone before sending (voided, cancelled). */
  skipReason: string | null;
}

/** Thrown when the data an email is about no longer exists (the email is then marked FAILED). */
export class EmailDataMissingError extends Error {}

function payloadId(payload: unknown, key: string): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
}

function oneLine(address: PostalAddress | null): string | null {
  if (!address) return null;
  return [address.line1, address.line2, address.city, `${address.state} ${address.pincode}`.trim()]
    .filter((part) => part && part.trim())
    .join(", ");
}

/** The logo as an absolute URL (local storage serves it at /media/… on APP_URL). */
function absoluteUrl(url: string | null): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  const base = getEnv().APP_URL;
  return base && url.startsWith("/") ? `${base.replace(/\/+$/, "")}${url}` : null;
}

export async function loadShop(): Promise<{ shop: EmailShop; timeZone: string; replyTo: string | null }> {
  const settings = await getSettings();
  return {
    shop: {
      name: settings.shopName,
      logoUrl: absoluteUrl(settings.logoUrl),
      email: settings.businessEmail,
      phone: settings.businessPhone,
      whatsapp: settings.whatsappNumber,
      address: oneLine(settings.businessAddress),
    },
    timeZone: settings.timeZone,
    replyTo: getEnv().EMAIL_REPLY_TO ?? settings.businessEmail ?? null,
  };
}

export function toEmailAddress(snapshot: AddressSnapshot): EmailAddress {
  return {
    name: snapshot.name,
    phone: snapshot.phone,
    lines: [
      snapshot.line1,
      snapshot.line2 ?? "",
      snapshot.landmark ? `Near ${snapshot.landmark}` : "",
      [snapshot.city, `${snapshot.state} ${snapshot.pincode}`.trim()].filter(Boolean).join(", "),
      snapshot.country && snapshot.country !== "India" ? snapshot.country : "",
    ].filter(Boolean),
  };
}

async function loadOrder(orderId: string): Promise<{ order: EmailOrder; status: OrderStatus }> {
  const row = await db.order.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true,
      placedAt: true,
      customerName: true,
      status: true,
      itemsSubtotal: true,
      orderDiscountAmount: true,
      shippingCharge: true,
      codFee: true,
      grandTotal: true,
      amountPaid: true,
      amountRefunded: true,
      paymentMode: true,
      shippingAddress: true,
      items: {
        select: { productName: true, variantName: true, quantity: true, lineTotal: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!row) throw new EmailDataMissingError("The order no longer exists.");
  return {
    status: row.status,
    order: {
      orderNumber: row.orderNumber,
      placedAt: row.placedAt.toISOString(),
      customerName: row.customerName,
      items: row.items.map((item) => ({
        name: itemDisplayName(item.productName, item.variantName),
        quantity: item.quantity,
        amount: item.lineTotal,
      })),
      itemsSubtotal: row.itemsSubtotal,
      discount: row.orderDiscountAmount,
      shippingCharge: row.shippingCharge,
      codFee: row.codFee,
      grandTotal: row.grandTotal,
      amountPaid: row.amountPaid,
      amountRefunded: row.amountRefunded,
      balanceDue: balanceDue(row.grandTotal, row.amountPaid, row.status),
      paymentMode: row.paymentMode,
      shippingAddress: toEmailAddress(
        parseAddressSnapshot(row.shippingAddress) ?? {
          name: row.customerName,
          phone: "",
          line1: "",
          city: "",
          state: "",
          pincode: "",
          country: "India",
        },
      ),
    },
  };
}

async function loadShipment(
  orderId: string,
  shipmentId: string | null,
): Promise<{ shipment: EmailShipment; status: ShipmentStatus } | null> {
  const row = await db.shipment.findFirst({
    where: shipmentId ? { id: shipmentId, orderId } : { activeForOrderId: orderId },
    select: {
      status: true,
      courierName: true,
      awbNumber: true,
      trackingUrl: true,
      estimatedDeliveryDate: true,
      paymentMode: true,
      codAmount: true,
      lastFailureReason: true,
    },
  });
  if (!row) return null;
  return {
    status: row.status,
    shipment: {
      courierName: row.courierName,
      awbNumber: row.awbNumber,
      trackingUrl: row.trackingUrl,
      estimatedDeliveryDate: row.estimatedDeliveryDate ? row.estimatedDeliveryDate.toISOString().slice(0, 10) : null,
      codAmount: row.paymentMode === "COD" ? row.codAmount : 0,
      failureReason: row.lastFailureReason,
    },
  };
}

/** The code and its purpose from a CUSTOMER_CODE email's payload, or null once it was wiped. */
export function parseCustomerCode(payload: unknown): { code: string; purpose: CustomerCodePurpose } | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { code, purpose } = payload as { code?: unknown; purpose?: unknown };
  if (typeof code !== "string" || !/^[0-9]{6}$/.test(code)) return null;
  if (typeof purpose !== "string" || !(CUSTOMER_CODE_PURPOSES as readonly string[]).includes(purpose)) return null;
  return { code, purpose: purpose as CustomerCodePurpose };
}

/** Render input, current state and attachments for one queued email (previews skip the PDF). */
export async function loadEmail(
  message: EmailMessageRef,
  options: { skipAttachments?: boolean } = {},
): Promise<LoadedEmail> {
  const { shop, timeZone, replyTo } = await loadShop();
  if (message.type === "SECURITY_ALERT") {
    // Everything the alert says was saved with it; replies would only reach the shop's own address.
    const securityAlert = parseSecurityAlert(message.payload);
    if (!securityAlert) throw new EmailDataMissingError("The security alert's details are missing.");
    return {
      input: { type: message.type, shop, timeZone, order: null, securityAlert },
      orderStatus: null,
      shipmentStatus: null,
      attachments: [],
      replyTo: null,
      skipReason: null,
    };
  }
  if (message.type === "CUSTOMER_CODE") {
    // The code is wiped from the outbox once sent: a code email can be rendered only while it waits.
    const customerCode = parseCustomerCode(message.payload);
    if (!customerCode) throw new EmailDataMissingError("This code has been sent and is no longer kept.");
    return {
      input: { type: message.type, shop, timeZone, order: null, customerCode },
      orderStatus: null,
      shipmentStatus: null,
      attachments: [],
      replyTo,
      skipReason: null,
    };
  }
  if (message.type === "TEST" || !message.orderId) {
    return {
      input: { type: message.type, shop, timeZone, order: null },
      orderStatus: null,
      shipmentStatus: null,
      attachments: [],
      replyTo,
      skipReason: null,
    };
  }
  const orderId = message.orderId;
  const { order, status } = await loadOrder(orderId);
  const input: EmailRenderInput = { type: message.type, shop, timeZone, order };
  let shipmentStatus: ShipmentStatus | null = null;
  let skipReason: string | null = null;
  const attachments: EmailAttachment[] = [];

  switch (message.type) {
    case "ORDER_SHIPPED":
    case "OUT_FOR_DELIVERY":
    case "DELIVERY_FAILED": {
      const loaded = await loadShipment(orderId, payloadId(message.payload, "shipmentId"));
      input.shipment = loaded?.shipment ?? null;
      shipmentStatus = loaded?.status ?? null;
      break;
    }
    case "PAYMENT_RECEIVED": {
      const id = payloadId(message.payload, "paymentId");
      const payment = id
        ? await db.payment.findFirst({
            where: { id, orderId },
            select: {
              amount: true,
              method: true,
              paidAt: true,
              transactionReference: true,
              status: true,
              gatewayMethod: true,
            },
          })
        : null;
      if (!payment) throw new EmailDataMissingError("The payment no longer exists.");
      if (payment.status !== "SUCCEEDED") skipReason = "The payment was voided before this email was sent.";
      input.payment = {
        amount: payment.amount,
        method: payment.method,
        paidAt: payment.paidAt.toISOString(),
        reference: payment.transactionReference,
        gatewayMethod: payment.gatewayMethod,
      };
      break;
    }
    case "REFUND_ISSUED": {
      const id = payloadId(message.payload, "refundId");
      const refund = id
        ? await db.refund.findFirst({
            where: { id, orderId },
            select: { amount: true, method: true, refundedAt: true, reference: true },
          })
        : null;
      if (!refund) throw new EmailDataMissingError("The refund no longer exists.");
      input.refund = {
        amount: refund.amount,
        method: refund.method,
        refundedAt: refund.refundedAt.toISOString(),
        reference: refund.reference,
      };
      break;
    }
    case "RETURN_REQUESTED":
    case "RETURN_RECEIVED": {
      const id = payloadId(message.payload, "returnId");
      const record = id
        ? await db.orderReturn.findFirst({
            where: { id, orderId },
            select: {
              status: true,
              items: {
                select: {
                  quantity: true,
                  orderItem: { select: { productName: true, variantName: true } },
                },
                orderBy: { createdAt: "asc" },
              },
            },
          })
        : null;
      if (!record) throw new EmailDataMissingError("The return no longer exists.");
      if (record.status === "CANCELLED") skipReason = "The return was cancelled before this email was sent.";
      input.returnInfo = {
        items: record.items.map((item) => ({
          name: itemDisplayName(item.orderItem.productName, item.orderItem.variantName),
          quantity: item.quantity,
        })),
      };
      break;
    }
    case "RETURN_DECLINED": {
      const id = payloadId(message.payload, "returnRequestId");
      const request = id
        ? await db.returnRequest.findFirst({
            where: { id, orderId },
            select: { items: true, decisionNote: true },
          })
        : null;
      if (!request) throw new EmailDataMissingError("The return request no longer exists.");
      const wanted = parseRequestItems(request.items);
      const names = await db.orderItem.findMany({
        where: { orderId, id: { in: wanted.map((item) => item.orderItemId) } },
        select: { id: true, productName: true, variantName: true },
      });
      const byId = new Map(names.map((item) => [item.id, itemDisplayName(item.productName, item.variantName)]));
      input.returnInfo = {
        items: wanted.map((item) => ({ name: byId.get(item.orderItemId) ?? "Item", quantity: item.quantity })),
        note: request.decisionNote,
      };
      break;
    }
    case "INVOICE_ISSUED": {
      const id = payloadId(message.payload, "invoiceId");
      const invoice = id
        ? await db.invoice.findFirst({
            where: { id, orderId },
            select: { id: true, invoiceNumber: true, issuedAt: true, grandTotal: true, status: true },
          })
        : null;
      if (!invoice) throw new EmailDataMissingError("The invoice no longer exists.");
      input.invoice = {
        invoiceNumber: invoice.invoiceNumber,
        issuedAt: invoice.issuedAt.toISOString(),
        grandTotal: invoice.grandTotal,
      };
      if (invoice.status !== "ISSUED") {
        skipReason = "The invoice was cancelled before this email was sent.";
      } else if (!options.skipAttachments) {
        const pdf = await renderInvoicePdf(invoice.id);
        attachments.push({ filename: pdf.filename, content: pdf.bytes, contentType: "application/pdf" });
      }
      break;
    }
    default:
      break;
  }

  return { input, orderStatus: status, shipmentStatus, attachments, replyTo, skipReason };
}

/** Statuses an email can be in once a sender is done with it. */
export type FinalEmailStatus = Extract<EmailStatus, "SENT" | "FAILED" | "SKIPPED">;
