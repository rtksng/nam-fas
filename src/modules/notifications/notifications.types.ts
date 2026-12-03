/**
 * Customer emails: kinds, labels and API shapes. Client-safe (no server imports).
 */
import type { EmailStatus, EmailType } from "@/generated/prisma/enums";

export type { EmailStatus, EmailType } from "@/generated/prisma/enums";

/** Every email a customer can receive about an order, in lifecycle order (test emails excluded). */
export const CUSTOMER_EMAIL_TYPES = [
  "ORDER_RECEIVED",
  "ORDER_CONFIRMED",
  "ORDER_PACKED",
  "ORDER_SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERY_FAILED",
  "ORDER_DELIVERED",
  "ORDER_CANCELLED",
  "PAYMENT_RECEIVED",
  "REFUND_ISSUED",
  "RETURN_REQUESTED",
  "RETURN_DECLINED",
  "RETURN_RECEIVED",
  "INVOICE_ISSUED",
] as const satisfies readonly EmailType[];

export type CustomerEmailType = (typeof CUSTOMER_EMAIL_TYPES)[number];

export interface EmailTypeInfo {
  /** Short name for the admin ("Order shipped"). */
  label: string;
  /** When it is sent, in plain words. */
  trigger: string;
  /** On unless the owner switches it off (packed is off: shipped follows soon after). */
  defaultEnabled: boolean;
}

export const EMAIL_TYPE_INFO: Record<EmailType, EmailTypeInfo> = {
  ORDER_RECEIVED: {
    label: "Order received",
    trigger: "When you create an order that is not confirmed yet.",
    defaultEnabled: true,
  },
  ORDER_CONFIRMED: {
    label: "Order confirmed",
    trigger: "When an order is confirmed and its sarees are reserved.",
    defaultEnabled: true,
  },
  ORDER_PACKED: {
    label: "Order packed",
    trigger: "When you mark an order as packed. Off by default: the shipped email usually follows soon.",
    defaultEnabled: false,
  },
  ORDER_SHIPPED: {
    label: "Order shipped",
    trigger: "When the parcel leaves with the courier, with the courier name, tracking number and link.",
    defaultEnabled: true,
  },
  OUT_FOR_DELIVERY: {
    label: "Out for delivery",
    trigger: "When the courier reports the parcel is out for delivery (with a reminder for cash on delivery).",
    defaultEnabled: true,
  },
  DELIVERY_FAILED: {
    label: "Delivery attempt failed",
    trigger: "When the courier could not deliver the parcel.",
    defaultEnabled: true,
  },
  ORDER_DELIVERED: {
    label: "Order delivered",
    trigger: "When the order is delivered.",
    defaultEnabled: true,
  },
  ORDER_CANCELLED: {
    label: "Order cancelled",
    trigger: "When an order is cancelled.",
    defaultEnabled: true,
  },
  PAYMENT_RECEIVED: {
    label: "Payment received",
    trigger: "When you record a payment from the customer (not cash collected by the courier).",
    defaultEnabled: true,
  },
  REFUND_ISSUED: {
    label: "Refund sent",
    trigger: "When you record a refund.",
    defaultEnabled: true,
  },
  RETURN_REQUESTED: {
    label: "Return requested",
    trigger:
      "When you record a customer return that is still on its way back, or accept a website customer's return request.",
    defaultEnabled: true,
  },
  RETURN_DECLINED: {
    label: "Return declined",
    trigger: "When you decline a website customer's return request, with the reason you give.",
    defaultEnabled: true,
  },
  RETURN_RECEIVED: {
    label: "Return received",
    trigger: "When a customer's returned items arrive and have been checked.",
    defaultEnabled: true,
  },
  INVOICE_ISSUED: {
    label: "Invoice",
    trigger: "When you issue an invoice. The PDF is attached.",
    defaultEnabled: true,
  },
  TEST: {
    label: "Test email",
    trigger: "Sent from this page to check that email works.",
    defaultEnabled: true,
  },
  SECURITY_ALERT: {
    label: "Security alert",
    trigger:
      "To you, at the admin's email address: a sign-in from a new browser, password and two-step sign-in changes, recovery codes, and repeated failed sign-ins. Always on.",
    defaultEnabled: true,
  },
  CUSTOMER_CODE: {
    label: "Customer sign-in code",
    trigger:
      "To a website customer who asks to sign in or to change their email: a 6-digit code, valid for 5 minutes. The code is never shown here and is wiped once sent. Always on.",
    defaultEnabled: true,
  },
};

/** What a customer's code is for (Better Auth's email code types this shop uses). */
export const CUSTOMER_CODE_PURPOSES = ["sign-in", "email-verification", "change-email"] as const;
export type CustomerCodePurpose = (typeof CUSTOMER_CODE_PURPOSES)[number];

/** How long a customer's code works; a code email not sent by then is not sent at all. */
export const CUSTOMER_CODE_VALID_MINUTES = 5;

export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  PENDING: "Waiting",
  SENDING: "Sending",
  SENT: "Sent",
  FAILED: "Failed",
  SKIPPED: "Not sent",
};

/** One email in the log. */
export interface EmailMessageDto {
  id: string;
  type: EmailType;
  status: EmailStatus;
  orderId: string | null;
  orderNumber: string | null;
  toEmail: string;
  /** Filled once the email has been rendered. */
  subject: string | null;
  attempts: number;
  /** Why the last attempt failed, or why it was not sent. */
  lastError: string | null;
  /** When the next automatic attempt happens (PENDING only). */
  nextAttemptAt: string | null;
  sentAt: string | null;
  createdAt: string;
  /** A resend or test asked for by the admin (not an automatic email). */
  manual: boolean;
}

export interface EmailTypeSetting {
  type: CustomerEmailType;
  enabled: boolean;
  defaultEnabled: boolean;
}

export interface EmailSettingsDto {
  /** Email is set up on the server (EMAIL_FROM, and SMTP_HOST or Brevo's API key). */
  configured: boolean;
  sender: { from: string; host: string } | null;
  /** Where customer replies go. */
  replyTo: string | null;
  types: EmailTypeSetting[];
}

export interface EmailPreviewDto {
  subject: string;
  html: string;
  text: string;
  /** "sample" = made-up example data; "order" = rendered for a real order. */
  source: "sample" | "order";
}
