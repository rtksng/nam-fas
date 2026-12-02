/**
 * Email templates (customer emails, and the owner's security alerts). Pure: they turn already-loaded
 * data into a subject, an HTML body and a plain-text body, so they are unit-tested directly and also
 * used for the admin previews.
 *
 * Every email is described once as a list of content blocks and rendered twice (HTML and text), so
 * both versions always say the same thing. The HTML is email-client safe: tables, inline styles, no
 * scripts, no external CSS. Every value from the database is HTML-escaped; links must be http(s).
 */
import { PAYMENT_METHOD_LABELS } from "@/components/shared/labels";
import { gatewayMethodLabel } from "@/modules/razorpay/razorpay.rules";
import type { PaymentMethod, PaymentMode } from "@/generated/prisma/enums";
import { formatDate, formatDateOnly } from "@/lib/datetime";
import { formatINR } from "@/lib/money";
import { securityAlertContent } from "@/modules/security-alerts/security-alerts.content";
import type { SecurityAlert } from "@/modules/security-alerts/security-alerts.types";

import { CUSTOMER_CODE_VALID_MINUTES, type CustomerCodePurpose, type EmailType } from "./notifications.types";

// ───────────── Input data ─────────────

export interface EmailShop {
  name: string;
  /** Absolute http(s) URL of the logo (relative URLs are not usable in an email). */
  logoUrl: string | null;
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  /** One line, e.g. "12 Silk Street, Bengaluru, Karnataka 560002". */
  address: string | null;
}

export interface EmailAddress {
  name: string;
  phone: string;
  lines: string[];
}

export interface EmailOrderLine {
  name: string;
  quantity: number;
  /** Line total after discounts, paise. */
  amount: number;
}

export interface EmailOrder {
  orderNumber: string;
  placedAt: string;
  customerName: string;
  items: EmailOrderLine[];
  itemsSubtotal: number;
  discount: number;
  shippingCharge: number;
  /** Cash on delivery fee (0 unless the order has one). */
  codFee: number;
  grandTotal: number;
  amountPaid: number;
  amountRefunded: number;
  balanceDue: number;
  paymentMode: PaymentMode;
  shippingAddress: EmailAddress;
}

export interface EmailShipment {
  courierName: string;
  awbNumber: string | null;
  trackingUrl: string | null;
  /** DATE value ("2026-11-30"). */
  estimatedDeliveryDate: string | null;
  /** Cash the courier collects, paise (0 for prepaid). */
  codAmount: number;
  failureReason: string | null;
}

export interface EmailPayment {
  amount: number;
  method: PaymentMethod;
  paidAt: string;
  reference: string | null;
  /** Online payments: how the customer paid at Razorpay (upi, card…). */
  gatewayMethod?: string | null;
}

export interface EmailRefund {
  amount: number;
  method: PaymentMethod | null;
  refundedAt: string;
  reference: string | null;
}

export interface EmailReturn {
  items: { name: string; quantity: number }[];
  /** RETURN_DECLINED: the owner's reason. */
  note?: string | null;
}

export interface EmailInvoice {
  invoiceNumber: string;
  issuedAt: string;
  grandTotal: number;
}

export interface EmailRenderInput {
  type: EmailType;
  shop: EmailShop;
  timeZone: string;
  /** Null only for test emails and security alerts. */
  order: EmailOrder | null;
  /** What a security alert is about (SECURITY_ALERT only). */
  securityAlert?: SecurityAlert | null;
  /** A website customer's code (CUSTOMER_CODE only). */
  customerCode?: { code: string; purpose: CustomerCodePurpose } | null;
  shipment?: EmailShipment | null;
  payment?: EmailPayment | null;
  refund?: EmailRefund | null;
  returnInfo?: EmailReturn | null;
  invoice?: EmailInvoice | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

// ───────────── Content model ─────────────

export type Block =
  | { kind: "paragraph"; text: string }
  | { kind: "note"; text: string; tone: "info" | "warning" }
  | { kind: "orderHeading"; order: EmailOrder }
  | { kind: "items"; order: EmailOrder }
  | { kind: "totals"; rows: [string, string][]; emphasis?: [string, string] }
  | { kind: "details"; title: string; rows: [string, string][] }
  | { kind: "list"; title: string; items: string[] }
  | { kind: "button"; href: string; label: string }
  | { kind: "address"; title: string; address: EmailAddress }
  | { kind: "code"; code: string };

export interface EmailContent {
  subject: string;
  /** Preview text shown next to the subject in the inbox. */
  preheader: string;
  title: string;
  blocks: Block[];
  /** Footer line explaining why the email was received. */
  reason: string;
  /** "owner" = a security alert to the admin: the footer has no "contact us" line. */
  audience?: "customer" | "owner";
}

// ───────────── Helpers ─────────────

const COLORS = {
  page: "#f6f3ef",
  card: "#ffffff",
  border: "#e8e1da",
  text: "#1f1a17",
  muted: "#6b625c",
  primary: "#7b1e3a",
  infoBg: "#f3eee9",
  warningBg: "#fdf4e3",
  warningText: "#7a4a00",
} as const;

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** An absolute http(s) URL, or null (never javascript:, data: or relative links). */
export function safeEmailUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function firstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0] ?? "";
  return first || "there";
}

function methodLabel(method: PaymentMethod | null): string {
  return method ? PAYMENT_METHOD_LABELS[method] : "Original payment method";
}

/** "UPI (online)" for a Razorpay payment, else the method's label. */
function paidByLabel(payment: EmailPayment): string {
  if (payment.method !== "RAZORPAY") return methodLabel(payment.method);
  const how = gatewayMethodLabel(payment.gatewayMethod);
  return how ? `${how} (online)` : "Online payment";
}

function amountRows(order: EmailOrder): { rows: [string, string][]; emphasis: [string, string] } {
  const rows: [string, string][] = [["Items", formatINR(order.itemsSubtotal)]];
  if (order.discount > 0) rows.push(["Discount", `−${formatINR(order.discount)}`]);
  rows.push(["Shipping", order.shippingCharge > 0 ? formatINR(order.shippingCharge) : "Free"]);
  if (order.codFee > 0) rows.push(["Cash on delivery fee", formatINR(order.codFee)]);
  return { rows, emphasis: ["Total", formatINR(order.grandTotal)] };
}

/** What the customer still has to do about money for an open order. */
function paymentNote(order: EmailOrder): Block | null {
  if (order.paymentMode === "COD" && order.balanceDue > 0) {
    return {
      kind: "note",
      tone: "info",
      text: `Cash on delivery: please keep ${formatINR(order.balanceDue)} ready to pay when your parcel arrives.`,
    };
  }
  if (order.balanceDue > 0) {
    return {
      kind: "note",
      tone: "info",
      text:
        order.amountPaid > 0
          ? `We have received ${formatINR(order.amountPaid)}. Amount still to pay: ${formatINR(order.balanceDue)}.`
          : `Amount to pay: ${formatINR(order.balanceDue)}. If you have not paid yet, we will share the payment details with you.`,
    };
  }
  return { kind: "note", tone: "info", text: "Paid in full. Thank you!" };
}

function shipmentRows(shipment: EmailShipment): [string, string][] {
  const rows: [string, string][] = [["Courier", shipment.courierName]];
  if (shipment.awbNumber) rows.push(["Tracking number", shipment.awbNumber]);
  if (shipment.estimatedDeliveryDate) rows.push(["Expected delivery", formatDateOnly(shipment.estimatedDeliveryDate)]);
  return rows;
}

function trackButton(shipment: EmailShipment | null | undefined): Block[] {
  const href = safeEmailUrl(shipment?.trackingUrl);
  return href ? [{ kind: "button", href, label: "Track your parcel" }] : [];
}

function codReminder(shipment: EmailShipment | null | undefined): Block[] {
  if (!shipment || shipment.codAmount <= 0) return [];
  return [
    {
      kind: "note",
      tone: "info",
      text: `Cash on delivery: please keep ${formatINR(shipment.codAmount)} ready for the courier.`,
    },
  ];
}

function requireOrder(input: EmailRenderInput): EmailOrder {
  if (!input.order) throw new Error(`The ${input.type} email needs an order.`);
  return input.order;
}

const CUSTOMER_CODE_WORDING: Record<
  CustomerCodePurpose,
  { subject: string; title: string; intro: string; reason: string }
> = {
  "sign-in": {
    subject: "is your sign-in code",
    title: "Your sign-in code",
    intro: "Enter this code to sign in:",
    reason: "someone asked to sign in to {shop} with this email address",
  },
  "email-verification": {
    subject: "is your code to confirm your email",
    title: "Confirm your email",
    intro: "Enter this code to confirm your email address:",
    reason: "someone asked to confirm this email address for an account at {shop}",
  },
  "change-email": {
    subject: "is your code to change your email",
    title: "Confirm your new email address",
    intro: "Enter this code to use this email address for your account:",
    reason: "someone asked to change their email at {shop} to this address",
  },
};

/** A customer's 6-digit code: the code itself in the subject and in large type, and how long it works. */
function customerCodeContent(code: string, purpose: CustomerCodePurpose, shop: EmailShop): EmailContent {
  const wording = CUSTOMER_CODE_WORDING[purpose];
  return {
    subject: `${code} ${wording.subject} for ${shop.name}`,
    preheader: `It works for ${CUSTOMER_CODE_VALID_MINUTES} minutes.`,
    title: wording.title,
    blocks: [
      { kind: "paragraph", text: wording.intro },
      { kind: "code", code },
      {
        kind: "paragraph",
        text: `The code works for ${CUSTOMER_CODE_VALID_MINUTES} minutes. Never share it: ${shop.name} will never ask you for it.`,
      },
      {
        kind: "note",
        tone: "info",
        text: "Did not ask for this code? You can ignore this email: nothing changes without the code.",
      },
    ],
    reason: `You are receiving this email because ${wording.reason.replace("{shop}", shop.name)}.`,
  };
}

// ───────────── The emails ─────────────

function buildContent(input: EmailRenderInput): EmailContent {
  const { shop } = input;
  const reason = `You are receiving this email because you placed an order with ${shop.name}.`;

  if (input.type === "SECURITY_ALERT") {
    if (!input.securityAlert) throw new Error("A security alert needs its details.");
    return securityAlertContent(input.securityAlert, shop, input.timeZone);
  }

  if (input.type === "CUSTOMER_CODE") {
    if (!input.customerCode) throw new Error("A sign-in code email needs its code.");
    return customerCodeContent(input.customerCode.code, input.customerCode.purpose, shop);
  }

  if (input.type === "TEST") {
    return {
      subject: `Test email from ${shop.name}`,
      preheader: "Customer emails are set up correctly.",
      title: "Email is working",
      blocks: [
        {
          kind: "paragraph",
          text: "This is a test email from your shop's admin panel. If you can read it, emails to your customers are set up correctly.",
        },
        {
          kind: "paragraph",
          text: "Customers will receive order updates like this one, with your shop's name and contact details.",
        },
      ],
      reason: `You are receiving this email because someone sent a test from the ${shop.name} admin panel.`,
    };
  }

  const order = requireOrder(input);
  const num = order.orderNumber;
  const hi: Block = { kind: "paragraph", text: `Hi ${firstName(order.customerName)},` };
  const totals = amountRows(order);
  const totalsBlock: Block = { kind: "totals", rows: totals.rows, emphasis: totals.emphasis };
  const address: Block = { kind: "address", title: "Delivering to", address: order.shippingAddress };
  const heading: Block = { kind: "orderHeading", order };
  const items: Block = { kind: "items", order };
  const note = paymentNote(order);
  const contactLine: Block = {
    kind: "paragraph",
    text: "If anything is not right, just reply to this email and we will help.",
  };

  switch (input.type) {
    case "ORDER_RECEIVED":
      return {
        subject: `We've received your order ${num}`,
        preheader: `Thank you for shopping with ${shop.name}. We'll confirm your order soon.`,
        title: "Thank you for your order",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: `We have received your order ${num} and will confirm it shortly. Here is what you ordered:`,
          },
          heading,
          items,
          totalsBlock,
          ...(note ? [note] : []),
          address,
        ],
        reason,
      };
    case "ORDER_CONFIRMED":
      return {
        subject: `Your order ${num} is confirmed`,
        preheader: "Your sarees are set aside for you. We'll let you know when they ship.",
        title: "Your order is confirmed",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: "Good news: your order is confirmed and your sarees are set aside for you. We will email you again when it is on its way.",
          },
          heading,
          items,
          totalsBlock,
          ...(note ? [note] : []),
          address,
        ],
        reason,
      };
    case "ORDER_PACKED":
      return {
        subject: `Your order ${num} is packed`,
        preheader: "It will be handed to the courier soon.",
        title: "Your order is packed",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: "Your sarees are packed and will be handed to the courier soon. We will send you the tracking details as soon as it ships.",
          },
          heading,
          items,
          address,
        ],
        reason,
      };
    case "ORDER_SHIPPED": {
      const shipment = input.shipment ?? null;
      return {
        subject: `Your order ${num} is on its way`,
        preheader: shipment?.awbNumber
          ? `${shipment.courierName} tracking number ${shipment.awbNumber}.`
          : "Your parcel has left our shop.",
        title: "Your order is on its way",
        blocks: [
          hi,
          { kind: "paragraph", text: `Your parcel for order ${num} has left our shop.` },
          ...(shipment ? [{ kind: "details", title: "Shipping details", rows: shipmentRows(shipment) } as Block] : []),
          ...trackButton(shipment),
          ...codReminder(shipment),
          heading,
          items,
          address,
        ],
        reason,
      };
    }
    case "OUT_FOR_DELIVERY": {
      const shipment = input.shipment ?? null;
      return {
        subject: `Your order ${num} is out for delivery`,
        preheader: "It should reach you today.",
        title: "Out for delivery today",
        blocks: [
          hi,
          { kind: "paragraph", text: `Your parcel for order ${num} is out for delivery and should reach you today.` },
          ...codReminder(shipment),
          ...(shipment ? [{ kind: "details", title: "Shipping details", rows: shipmentRows(shipment) } as Block] : []),
          ...trackButton(shipment),
          address,
        ],
        reason,
      };
    }
    case "DELIVERY_FAILED": {
      const shipment = input.shipment ?? null;
      const courierNote = shipment?.failureReason?.trim();
      return {
        subject: `We couldn't deliver your order ${num}`,
        preheader: "The courier will usually try again.",
        title: "Delivery attempt unsuccessful",
        blocks: [
          hi,
          { kind: "paragraph", text: `The courier tried to deliver your parcel for order ${num} but could not.` },
          ...(courierNote ? [{ kind: "note", tone: "warning", text: `Courier's note: ${courierNote}` } as Block] : []),
          {
            kind: "paragraph",
            text: "The courier usually tries again. If you need to change the address or the delivery time, reply to this email or contact us.",
          },
          ...(shipment ? [{ kind: "details", title: "Shipping details", rows: shipmentRows(shipment) } as Block] : []),
          ...trackButton(shipment),
          address,
        ],
        reason,
      };
    }
    case "ORDER_DELIVERED":
      return {
        subject: `Your order ${num} has been delivered`,
        preheader: "Thank you for shopping with us.",
        title: "Delivered! We hope you love it",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: `Your order ${num} has been delivered. Thank you for shopping with ${shop.name}. We hope you love your sarees!`,
          },
          heading,
          items,
          contactLine,
        ],
        reason,
      };
    case "ORDER_CANCELLED": {
      const paid = order.amountPaid - order.amountRefunded;
      return {
        subject: `Your order ${num} has been cancelled`,
        preheader: paid > 0 ? "We will refund what you paid." : "No payment is due for this order.",
        title: "Your order has been cancelled",
        blocks: [
          hi,
          { kind: "paragraph", text: `Your order ${num} has been cancelled.` },
          ...(paid > 0
            ? [
                {
                  kind: "note",
                  tone: "info",
                  text: `You paid ${formatINR(paid)} for this order. We will refund it and email you when the refund has been sent.`,
                } as Block,
              ]
            : []),
          heading,
          items,
          { kind: "paragraph", text: "If you did not expect this, please reply to this email." },
        ],
        reason,
      };
    }
    case "PAYMENT_RECEIVED": {
      const payment = input.payment;
      if (!payment) throw new Error("The payment email needs the payment.");
      const rows: [string, string][] = [
        ["Amount", formatINR(payment.amount)],
        ["Paid by", paidByLabel(payment)],
        ["Date", formatDate(payment.paidAt, input.timeZone)],
      ];
      if (payment.reference) rows.push(["Reference", payment.reference]);
      const summary: [string, string][] = [
        ["Order total", formatINR(order.grandTotal)],
        ["Paid so far", formatINR(order.amountPaid - order.amountRefunded)],
      ];
      return {
        subject: `Payment received for order ${num}`,
        preheader: `We've received ${formatINR(payment.amount)}. Thank you!`,
        title: "Payment received, thank you",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: `We have received your payment of ${formatINR(payment.amount)} for order ${num}.`,
          },
          { kind: "details", title: "Payment", rows },
          {
            kind: "totals",
            rows: summary,
            emphasis: ["Balance due", order.balanceDue > 0 ? formatINR(order.balanceDue) : "Nothing, fully paid"],
          },
        ],
        reason,
      };
    }
    case "REFUND_ISSUED": {
      const refund = input.refund;
      if (!refund) throw new Error("The refund email needs the refund.");
      const rows: [string, string][] = [
        ["Amount", formatINR(refund.amount)],
        ["Refunded via", methodLabel(refund.method)],
        ["Date", formatDate(refund.refundedAt, input.timeZone)],
      ];
      if (refund.reference) rows.push(["Reference", refund.reference]);
      return {
        subject: `Refund of ${formatINR(refund.amount)} for order ${num}`,
        preheader: "It can take a few working days to reach your account.",
        title: "Your refund is on its way",
        blocks: [
          hi,
          { kind: "paragraph", text: `We have sent you a refund of ${formatINR(refund.amount)} for order ${num}.` },
          { kind: "details", title: "Refund", rows },
          {
            kind: "paragraph",
            text: "Depending on your bank, it can take a few working days to show in your account.",
          },
        ],
        reason,
      };
    }
    case "RETURN_REQUESTED":
    case "RETURN_RECEIVED": {
      const received = input.type === "RETURN_RECEIVED";
      const lines = (input.returnInfo?.items ?? []).map((item) => `${item.name} × ${item.quantity}`);
      return {
        subject: received ? `We've received your returned items (order ${num})` : `Your return for order ${num}`,
        preheader: received ? "Your return has arrived and been checked." : "We'll update you when it reaches us.",
        title: received ? "Your return has arrived" : "We've noted your return",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: received
              ? `Your returned items for order ${num} have reached us and been checked.`
              : `We have recorded your return for order ${num}. Once the items reach us and we have checked them, we will email you again.`,
          },
          { kind: "list", title: received ? "Items received" : "Items being returned", items: lines },
          ...(received
            ? [
                {
                  kind: "note",
                  tone: "info",
                  text: "If a refund is due, we will send it and email you when it has been sent.",
                } as Block,
              ]
            : []),
        ],
        reason,
      };
    }
    case "RETURN_DECLINED": {
      const lines = (input.returnInfo?.items ?? []).map((item) => `${item.name} × ${item.quantity}`);
      return {
        subject: `About your return request for order ${num}`,
        preheader: "We looked at your return request.",
        title: "Your return request",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: `We looked at your return request for order ${num} and cannot accept it this time.`,
          },
          ...(input.returnInfo?.note ? [{ kind: "note", tone: "info", text: input.returnInfo.note } as Block] : []),
          { kind: "list", title: "Items in the request", items: lines },
          contactLine,
        ],
        reason,
      };
    }
    case "INVOICE_ISSUED": {
      const invoice = input.invoice;
      if (!invoice) throw new Error("The invoice email needs the invoice.");
      return {
        subject: `Invoice ${invoice.invoiceNumber} for order ${num}`,
        preheader: "Your invoice is attached as a PDF.",
        title: "Your invoice",
        blocks: [
          hi,
          {
            kind: "paragraph",
            text: `Please find attached invoice ${invoice.invoiceNumber} for your order ${num}.`,
          },
          {
            kind: "details",
            title: "Invoice",
            rows: [
              ["Invoice number", invoice.invoiceNumber],
              ["Date", formatDate(invoice.issuedAt, input.timeZone)],
              ["Amount", formatINR(invoice.grandTotal)],
            ],
          },
        ],
        reason,
      };
    }
  }
}

// ───────────── HTML ─────────────

function paragraphHtml(text: string): string {
  return `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:${COLORS.text};">${escapeHtml(text)}</p>`;
}

function sectionTitleHtml(title: string): string {
  return `<p style="margin:18px 0 8px;font-size:12px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${COLORS.muted};">${escapeHtml(title)}</p>`;
}

function rowsHtml(rows: [string, string][], emphasis?: [string, string]): string {
  const cells = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 0;font-size:14px;color:${COLORS.muted};">${escapeHtml(label)}</td><td align="right" style="padding:4px 0;font-size:14px;color:${COLORS.text};">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  const strong = emphasis
    ? `<tr><td style="padding:10px 0 4px;border-top:1px solid ${COLORS.border};font-size:15px;font-weight:700;color:${COLORS.text};">${escapeHtml(emphasis[0])}</td><td align="right" style="padding:10px 0 4px;border-top:1px solid ${COLORS.border};font-size:15px;font-weight:700;color:${COLORS.text};">${escapeHtml(emphasis[1])}</td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px;">${cells}${strong}</table>`;
}

function blockHtml(block: Block, timeZone: string): string {
  switch (block.kind) {
    case "paragraph":
      return paragraphHtml(block.text);
    case "note": {
      const warning = block.tone === "warning";
      return `<p style="margin:0 0 14px;padding:12px 14px;border-radius:8px;font-size:14px;line-height:1.5;background:${warning ? COLORS.warningBg : COLORS.infoBg};color:${warning ? COLORS.warningText : COLORS.text};">${escapeHtml(block.text)}</p>`;
    }
    case "orderHeading":
      return `<p style="margin:18px 0 4px;font-size:14px;color:${COLORS.muted};">Order <strong style="color:${COLORS.text};">${escapeHtml(block.order.orderNumber)}</strong> · placed ${escapeHtml(formatDate(block.order.placedAt, timeZone))}</p>`;
    case "items": {
      const rows = block.order.items
        .map(
          (item) =>
            `<tr><td style="padding:10px 0;border-bottom:1px solid ${COLORS.border};font-size:14px;color:${COLORS.text};"><strong>${escapeHtml(item.name)}</strong><br><span style="color:${COLORS.muted};">Qty ${item.quantity}</span></td><td align="right" valign="top" style="padding:10px 0;border-bottom:1px solid ${COLORS.border};font-size:14px;color:${COLORS.text};white-space:nowrap;">${escapeHtml(formatINR(item.amount))}</td></tr>`,
        )
        .join("");
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 10px;">${rows}</table>`;
    }
    case "totals":
      return rowsHtml(block.rows, block.emphasis);
    case "details":
      return `${sectionTitleHtml(block.title)}${rowsHtml(block.rows)}`;
    case "list": {
      const items = block.items
        .map((item) => `<li style="margin:0 0 4px;font-size:14px;color:${COLORS.text};">${escapeHtml(item)}</li>`)
        .join("");
      return `${sectionTitleHtml(block.title)}<ul style="margin:0 0 14px;padding-left:20px;">${items}</ul>`;
    }
    case "button":
      return `<p style="margin:4px 0 18px;"><a href="${escapeHtml(block.href)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${COLORS.primary};color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">${escapeHtml(block.label)}</a></p>`;
    case "address": {
      const lines = [block.address.name, ...block.address.lines, block.address.phone].filter(Boolean);
      return `${sectionTitleHtml(block.title)}<p style="margin:0 0 14px;font-size:14px;line-height:1.55;color:${COLORS.text};">${lines.map(escapeHtml).join("<br>")}</p>`;
    }
    case "code":
      return `<p style="margin:6px 0 18px;padding:14px 18px;border-radius:10px;background:${COLORS.infoBg};font-family:Menlo,Consolas,'Courier New',monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:${COLORS.text};text-align:center;">${escapeHtml(block.code)}</p>`;
  }
}

function contactParts(shop: EmailShop): string[] {
  const parts: string[] = [];
  if (shop.phone) parts.push(`Phone ${shop.phone}`);
  if (shop.whatsapp && shop.whatsapp !== shop.phone) parts.push(`WhatsApp ${shop.whatsapp}`);
  if (shop.email) parts.push(shop.email);
  return parts;
}

function renderHtml(content: EmailContent, input: EmailRenderInput): string {
  const { shop } = input;
  const logo = safeEmailUrl(shop.logoUrl);
  const header = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(shop.name)}" height="44" style="display:block;height:44px;width:auto;border:0;">`
    : `<span style="font-size:20px;font-weight:700;color:${COLORS.primary};">${escapeHtml(shop.name)}</span>`;
  const body = content.blocks.map((block) => blockHtml(block, input.timeZone)).join("");
  const contact = contactParts(shop);
  const footer = [
    `<strong>${escapeHtml(shop.name)}</strong>${shop.address ? ` · ${escapeHtml(shop.address)}` : ""}`,
    content.audience === "owner"
      ? null
      : contact.length
        ? `Questions? Reply to this email or contact us: ${contact.map(escapeHtml).join(" · ")}`
        : "Questions? Reply to this email.",
    escapeHtml(content.reason),
  ]
    .filter((line): line is string => line !== null)
    .map((line) => `<p style="margin:0 0 6px;">${line}</p>`)
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(content.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.page};">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(content.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.page};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${FONT};">
<tr><td style="padding:0 4px 16px;">${header}</td></tr>
<tr><td style="background:${COLORS.card};border:1px solid ${COLORS.border};border-radius:12px;padding:28px 28px 14px;">
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:700;color:${COLORS.text};">${escapeHtml(content.title)}</h1>
${body}
</td></tr>
<tr><td style="padding:16px 8px 0;font-size:12px;line-height:1.5;color:${COLORS.muted};">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ───────────── Plain text ─────────────

function blockText(block: Block, timeZone: string): string {
  switch (block.kind) {
    case "paragraph":
    case "note":
      return block.text;
    case "orderHeading":
      return `Order ${block.order.orderNumber} · placed ${formatDate(block.order.placedAt, timeZone)}`;
    case "items":
      return block.order.items.map((item) => `- ${item.name} × ${item.quantity}: ${formatINR(item.amount)}`).join("\n");
    case "totals":
      return [...block.rows, ...(block.emphasis ? [block.emphasis] : [])]
        .map(([label, value]) => `${label}: ${value}`)
        .join("\n");
    case "details":
      return [block.title.toUpperCase(), ...block.rows.map(([label, value]) => `${label}: ${value}`)].join("\n");
    case "list":
      return [block.title.toUpperCase(), ...block.items.map((item) => `- ${item}`)].join("\n");
    case "button":
      return `${block.label}: ${block.href}`;
    case "address":
      return [block.title.toUpperCase(), block.address.name, ...block.address.lines, block.address.phone]
        .filter(Boolean)
        .join("\n");
    case "code":
      return block.code;
  }
}

function renderText(content: EmailContent, input: EmailRenderInput): string {
  const contact = contactParts(input.shop);
  return [
    content.title,
    "",
    content.blocks.map((block) => blockText(block, input.timeZone)).join("\n\n"),
    "",
    "--",
    input.shop.name + (input.shop.address ? `, ${input.shop.address}` : ""),
    content.audience === "owner"
      ? null
      : contact.length
        ? `Questions? Reply to this email or contact us: ${contact.join(" · ")}`
        : "Questions? Reply to this email.",
    content.reason,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

/** Subject, HTML and plain text for one customer email. */
export function renderCustomerEmail(input: EmailRenderInput): RenderedEmail {
  const content = buildContent(input);
  return { subject: content.subject, html: renderHtml(content, input), text: renderText(content, input) };
}

// ───────────── Sample data (previews) ─────────────

/** A realistic made-up order for previewing every email in the admin. */
export function sampleEmailInput(
  type: EmailType,
  shop: EmailShop,
  timeZone: string,
  now = new Date(),
): EmailRenderInput {
  const placedAt = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  const cod = type === "OUT_FOR_DELIVERY";
  const codFee = cod ? 3_900 : 0;
  const grandTotal = 1_749_700 + codFee;
  const order: EmailOrder = {
    orderNumber: "ORD-2026-00042",
    placedAt,
    customerName: "Ananya Sharma",
    items: [
      { name: "Kanjivaram Silk Saree (Maroon)", quantity: 1, amount: 1_249_900 },
      { name: "Chanderi Cotton Saree", quantity: 2, amount: 499_800 },
    ],
    itemsSubtotal: 1_749_700,
    discount: 0,
    shippingCharge: 0,
    codFee,
    grandTotal,
    amountPaid: cod ? 0 : grandTotal,
    amountRefunded: type === "REFUND_ISSUED" ? 249_900 : 0,
    balanceDue: cod ? grandTotal : 0,
    paymentMode: cod ? "COD" : "PREPAID",
    shippingAddress: {
      name: "Ananya Sharma",
      phone: "+91 98765 43210",
      lines: ["Flat 4B, Lotus Residency", "MG Road, near City Mall", "Pune, Maharashtra 411001"],
    },
  };
  return {
    type,
    shop,
    timeZone,
    order: type === "TEST" || type === "SECURITY_ALERT" || type === "CUSTOMER_CODE" ? null : order,
    customerCode: { code: "482916", purpose: "sign-in" },
    shipment: {
      courierName: "India Post",
      awbNumber: "EE123456789IN",
      trackingUrl: "https://www.indiapost.gov.in/",
      estimatedDeliveryDate: new Date(now.getTime() + 3 * 86_400_000).toISOString().slice(0, 10),
      codAmount: cod ? 1_749_700 : 0,
      failureReason: type === "DELIVERY_FAILED" ? "Customer not available at the address" : null,
    },
    payment: { amount: 1_749_700, method: "UPI", paidAt: now.toISOString(), reference: "412345678901" },
    refund: { amount: 249_900, method: "UPI", refundedAt: now.toISOString(), reference: "RF-20261127" },
    returnInfo: { items: [{ name: "Chanderi Cotton Saree", quantity: 1 }] },
    invoice: { invoiceNumber: "INV/2627/00042", issuedAt: now.toISOString(), grandTotal: 1_749_700 },
    securityAlert: {
      kind: "NEW_DEVICE_SIGN_IN",
      at: now.toISOString(),
      ip: "203.0.113.24",
      device: "Chrome on Windows",
      method: "TOTP",
      recoveryCodesLeft: null,
      where: null,
      orderNumber: null,
      amount: null,
      problem: null,
      detail: null,
      day: null,
      count: null,
      lines: null,
    },
  };
}
