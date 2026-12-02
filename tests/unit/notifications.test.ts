import { describe, expect, it, vi } from "vitest";

import { describeSmtpError, EmailSendError, isLoopbackHost } from "@/lib/email/mailer";
import {
  emailDedupeKey,
  isEmailTypeEnabled,
  MAX_EMAIL_ATTEMPTS,
  nextRetryDelayMs,
  parseEmailToggles,
  supersededReason,
} from "@/modules/notifications/notifications.rules";
import {
  type EmailRenderInput,
  escapeHtml,
  renderCustomerEmail,
  safeEmailUrl,
  sampleEmailInput,
} from "@/modules/notifications/notifications.templates";
import { CUSTOMER_EMAIL_TYPES, EMAIL_TYPE_INFO } from "@/modules/notifications/notifications.types";

const SHOP = {
  name: "My Saree Shop",
  logoUrl: null,
  email: "hello@mysareeshop.in",
  phone: "+91 98765 00000",
  whatsapp: "+91 98765 00000",
  address: "1 Silk Street, Bengaluru, Karnataka 560002",
};
const TZ = "Asia/Kolkata";
const NOW = new Date("2026-11-27T06:30:00Z");

function sample(type: Parameters<typeof sampleEmailInput>[0]): EmailRenderInput {
  return sampleEmailInput(type, SHOP, TZ, NOW);
}

describe("email rules", () => {
  it("retries after 1, 5 and 30 minutes, then gives up", () => {
    expect([1, 2, 3, 4].map(nextRetryDelayMs)).toEqual([60_000, 300_000, 1_800_000, null]);
    expect(MAX_EMAIL_ATTEMPTS).toBe(4);
  });

  it("uses the owner's switches, else each email's default", () => {
    expect(isEmailTypeEnabled("ORDER_CONFIRMED", {})).toBe(true);
    expect(isEmailTypeEnabled("ORDER_PACKED", {})).toBe(false);
    expect(isEmailTypeEnabled("ORDER_PACKED", { ORDER_PACKED: true })).toBe(true);
    expect(isEmailTypeEnabled("ORDER_CONFIRMED", { ORDER_CONFIRMED: false })).toBe(false);
    expect(parseEmailToggles({ ORDER_SHIPPED: false, NOPE: true, ORDER_DELIVERED: "yes" })).toEqual({
      ORDER_SHIPPED: false,
    });
    expect(parseEmailToggles(null)).toEqual({});
  });

  it("builds one key per event", () => {
    expect(emailDedupeKey("REFUND_ISSUED", "order-1", "refund-9")).toBe("REFUND_ISSUED:order-1:refund-9");
  });

  it("does not send emails the order has already moved past", () => {
    const check = (
      type: Parameters<typeof supersededReason>[0]["type"],
      orderStatus: string,
      shipmentStatus: string | null = null,
    ) => supersededReason({ type, orderStatus: orderStatus as never, shipmentStatus: shipmentStatus as never });
    expect(check("ORDER_RECEIVED", "PENDING")).toBeNull();
    expect(check("ORDER_RECEIVED", "CONFIRMED")).not.toBeNull();
    expect(check("ORDER_SHIPPED", "SHIPPED")).toBeNull();
    expect(check("ORDER_SHIPPED", "DELIVERED")).not.toBeNull();
    expect(check("ORDER_CONFIRMED", "CANCELLED")).not.toBeNull();
    expect(check("ORDER_CONFIRMED", "PACKED")).toBeNull();
    expect(check("OUT_FOR_DELIVERY", "SHIPPED", "OUT_FOR_DELIVERY")).toBeNull();
    expect(check("OUT_FOR_DELIVERY", "DELIVERED", "DELIVERED")).not.toBeNull();
    expect(check("ORDER_DELIVERED", "RETURNED")).toBeNull();
  });
});

describe("email templates", () => {
  it("renders every kind of email with a subject, HTML and plain text", () => {
    for (const type of [...CUSTOMER_EMAIL_TYPES, "TEST" as const]) {
      const email = renderCustomerEmail(sample(type));
      expect(email.subject.length, type).toBeGreaterThan(5);
      expect(email.html, type).toContain("<!doctype html>");
      expect(email.html, type).toContain("My Saree Shop");
      expect(email.text, type).toContain("My Saree Shop");
      if (type !== "TEST") expect(email.subject, type).toContain("ORD-2026-00042");
      expect(EMAIL_TYPE_INFO[type].label.length).toBeGreaterThan(3);
    }
  });

  it("sends a customer's code in large type, says how long it works, and needs no order", () => {
    const input = sample("CUSTOMER_CODE");
    expect(input.order).toBeNull();
    const signIn = renderCustomerEmail(input);
    expect(signIn.subject).toBe("482916 is your sign-in code for My Saree Shop");
    expect(signIn.text).toContain("482916");
    expect(signIn.text).toContain("5 minutes");
    expect(signIn.html).toContain("letter-spacing:8px");
    expect(signIn.html).not.toContain("ORD-2026-00042");
    const change = renderCustomerEmail({ ...input, customerCode: { code: "000123", purpose: "change-email" } });
    expect(change.subject).toBe("000123 is your code to change your email for My Saree Shop");
    expect(EMAIL_TYPE_INFO.CUSTOMER_CODE.label).toBe("Customer sign-in code");
  });

  it("escapes everything that came from the database", () => {
    const input = sample("ORDER_CONFIRMED");
    input.order!.customerName = `<img src=x onerror=alert(1)> Asha`;
    input.order!.items[0]!.name = `Silk "Saree" <script>alert(1)</script>`;
    input.shop = { ...SHOP, name: "R&D <Sarees>" };
    const email = renderCustomerEmail(input);
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img src=x");
    expect(email.html).toContain("Silk &quot;Saree&quot; &lt;script&gt;");
    expect(email.html).toContain("R&amp;D &lt;Sarees&gt;");
    // The plain-text version is not HTML: it keeps the characters as typed.
    expect(email.text).toContain(`Silk "Saree" <script>`);
    expect(escapeHtml(`'"<>&`)).toBe("&#39;&quot;&lt;&gt;&amp;");
  });

  it("links only to http(s) tracking pages and logos", () => {
    expect(safeEmailUrl("javascript:alert(1)")).toBeNull();
    expect(safeEmailUrl("data:text/html,hi")).toBeNull();
    expect(safeEmailUrl("/media/logo.webp")).toBeNull();
    expect(safeEmailUrl(" https://track.example.test/A1 ")).toBe("https://track.example.test/A1");

    const input = sample("ORDER_SHIPPED");
    input.shipment!.trackingUrl = "javascript:alert(1)";
    const email = renderCustomerEmail(input);
    expect(email.html).not.toContain("javascript:");
    expect(email.html).not.toContain("Track your parcel");
  });

  it("says the right thing about money", () => {
    const cod = renderCustomerEmail(sample("OUT_FOR_DELIVERY"));
    expect(cod.text).toContain("Cash on delivery: please keep ₹17,497.00 ready for the courier.");

    const confirmed = renderCustomerEmail(sample("ORDER_CONFIRMED"));
    expect(confirmed.text).toContain("Paid in full. Thank you!");
    expect(confirmed.text).toContain("Total: ₹17,497.00");

    const refund = renderCustomerEmail(sample("REFUND_ISSUED"));
    expect(refund.subject).toBe("Refund of ₹2,499.00 for order ORD-2026-00042");
    expect(refund.text).toContain("Refunded via: UPI");
  });

  it("shows the courier's note when a delivery failed, and the items of a return", () => {
    expect(renderCustomerEmail(sample("DELIVERY_FAILED")).text).toContain(
      "Courier's note: Customer not available at the address",
    );
    expect(renderCustomerEmail(sample("RETURN_RECEIVED")).text).toContain("Chanderi Cotton Saree × 1");
  });

  it("uses the logo only when it is an absolute http(s) URL", () => {
    const withLogo = sampleEmailInput(
      "ORDER_DELIVERED",
      { ...SHOP, logoUrl: "https://cdn.example.test/logo.webp" },
      TZ,
      NOW,
    );
    expect(renderCustomerEmail(withLogo).html).toContain('<img src="https://cdn.example.test/logo.webp"');
    const relative = sampleEmailInput("ORDER_DELIVERED", { ...SHOP, logoUrl: "/media/logo.webp" }, TZ, NOW);
    expect(renderCustomerEmail(relative).html).not.toContain("<img");
  });
});

describe("mail server errors", () => {
  it("turns SMTP errors into plain messages and decides whether to retry", () => {
    expect(describeSmtpError({ code: "EAUTH", message: "535 bad credentials" })).toMatchObject({ permanent: false });
    expect(describeSmtpError({ code: "EAUTH" }).message).toContain("app password");
    expect(describeSmtpError({ code: "EENVELOPE", responseCode: 550 })).toMatchObject({ permanent: true });
    expect(describeSmtpError({ code: "ECONNECTION" })).toMatchObject({ permanent: false });
    // What Nodemailer reports when nothing listens on the SMTP port (seen with a stopped mail server).
    const refused = describeSmtpError({ code: "ESOCKET", message: "connect ECONNREFUSED 127.0.0.1:2525" });
    expect(refused).toMatchObject({ permanent: false });
    expect(refused.message).toMatch(/^Could not reach the mail server\./);
    // The admin page adds "Will try again at …" itself; the reason must not promise a retry.
    expect(refused.message).not.toMatch(/tried again/i);
    expect(describeSmtpError({ responseCode: 421, message: "421 Try again later" })).toMatchObject({
      permanent: false,
    });
    expect(describeSmtpError({ responseCode: 554, message: "554 Message rejected" })).toMatchObject({
      permanent: true,
    });
  });

  it("recognises send errors made by another copy of the mailer module", async () => {
    // Next.js loads the mailer once for instrumentation.ts and once for the routes; the shared SMTP
    // transport can throw errors from either copy.
    vi.resetModules();
    const otherCopy = await import("@/lib/email/mailer");
    expect(otherCopy.EmailSendError).not.toBe(EmailSendError);
    const error = new otherCopy.EmailSendError("Could not reach the mail server.", false);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(describeSmtpError(error)).toBe(error);
    expect(new Error("plain")).not.toBeInstanceOf(EmailSendError);
    expect({ permanent: true }).not.toBeInstanceOf(EmailSendError);
  });

  it("lets only a mail relay on this same computer talk without encryption", () => {
    for (const host of ["localhost", "127.0.0.1", "127.0.0.53", "::1", "[::1]", " LOCALHOST "]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    for (const host of [
      "smtp.gmail.com",
      "10.0.0.5",
      "localhost.example.com",
      "127.0.0.1.example.com",
      "::ffff:10.0.0.1",
    ]) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });
});
