/**
 * The words of each security alert email (rendered by notifications.templates, like customer emails).
 * Pure and client-safe. Alerts carry no links on purpose: the owner signs in the usual way, which
 * keeps them from getting used to clicking links in security emails.
 */
import { formatDateOnly, formatDateTime } from "@/lib/datetime";
import { formatINR } from "@/lib/money";
import type { Block, EmailContent, EmailShop } from "@/modules/notifications/notifications.templates";

import type { SecurityAlert, SecurityAlertSignInMethod } from "./security-alerts.types";

const METHOD_LABELS: Record<SecurityAlertSignInMethod, string> = {
  PASSWORD: "Password only",
  TOTP: "Password and app code",
  RECOVERY_CODE: "Password and a recovery code",
};

const IF_YOU = "If this was you, you can ignore this email.";
const CHANGE_PASSWORD =
  "If this wasn't you, sign in and change your password now in Settings → Security (that signs out every device), then turn on two-step sign-in if it is off.";
const LOCKED_OUT =
  "Can't sign in any more? Ask the person who set up your server to run pnpm admin:init --reset-password.";
const SERVER_ACCESS =
  "If nobody you trust did this, someone can run commands on your server: contact the person who runs it straight away.";
const HOURLY = "You get at most one of these emails an hour.";
const RAZORPAY_DASHBOARD = "the Razorpay Dashboard (dashboard.razorpay.com)";

function details(alert: SecurityAlert, timeZone: string, extra: [string, string][] = []): Block {
  const rows: [string, string][] = [["When", formatDateTime(alert.at, timeZone)]];
  if (alert.device) rows.push(["Browser", alert.device]);
  if (alert.ip) rows.push(["IP address", alert.ip]);
  return { kind: "details", title: "Details", rows: [...rows, ...extra] };
}

/** The order, amount and Razorpay detail of a payment alert. */
function paymentRows(alert: SecurityAlert): [string, string][] {
  const rows: [string, string][] = [];
  if (alert.orderNumber) rows.push(["Order", alert.orderNumber]);
  if (alert.amount !== null) rows.push(["Amount", formatINR(alert.amount)]);
  if (alert.detail) rows.push(["Razorpay", alert.detail]);
  return rows;
}

const info = (text: string): Block => ({ kind: "note", text, tone: "info" });
const warning = (text: string): Block => ({ kind: "note", text, tone: "warning" });
const paragraph = (text: string): Block => ({ kind: "paragraph", text });

/** Subject, title and blocks of one security alert. */
export function securityAlertContent(alert: SecurityAlert, shop: EmailShop, timeZone: string): EmailContent {
  const admin = `${shop.name} admin`;
  const base = {
    reason: `You are receiving this security alert because you are the administrator of ${shop.name}. Security alerts cannot be switched off.`,
    audience: "owner" as const,
  };

  switch (alert.kind) {
    case "NEW_DEVICE_SIGN_IN":
      return {
        ...base,
        subject: `New sign-in to the ${admin}`,
        preheader: "Your admin was signed in to from a browser that has not been used before.",
        title: "New sign-in to your admin",
        blocks: [
          paragraph("Your shop admin was signed in to from a browser that has not been used for it before."),
          details(alert, timeZone, alert.method ? [["Signed in with", METHOD_LABELS[alert.method]]] : []),
          info(IF_YOU),
          warning(CHANGE_PASSWORD),
        ],
      };
    case "TWO_FACTOR_FAILED":
      return {
        ...base,
        subject: `Someone entered your ${admin} password`,
        preheader: "The right password was entered, but not the two-step code.",
        title: "Your password was entered, but not the code",
        blocks: [
          paragraph(
            "Someone entered the right password for your shop admin but not the code from your authenticator app, so they could not sign in.",
          ),
          details(alert, timeZone),
          warning(
            "If this wasn't you, someone knows your password: two-step sign-in kept them out. Change your password now in Settings → Security.",
          ),
          info(`${IF_YOU} ${HOURLY}`),
        ],
      };
    case "SIGN_IN_LIMIT_REACHED":
      return {
        ...base,
        subject: `Failed sign-ins to the ${admin}`,
        preheader: "Sign-ins with a wrong password reached the limit and are paused for 15 minutes.",
        title: "Several failed sign-in attempts",
        blocks: [
          paragraph(
            "Someone tried to sign in to your shop admin with a wrong password several times, so further attempts are paused for 15 minutes. Browsers you have signed in with before can still sign in.",
          ),
          details(alert, timeZone),
          info(`${IF_YOU} ${HOURLY}`),
          warning(
            "If this wasn't you, make sure your password is long and not used anywhere else, and turn on two-step sign-in.",
          ),
        ],
      };
    case "PASSWORD_CHANGED":
      return {
        ...base,
        subject: `Your ${admin} password was changed`,
        preheader: "The admin password was changed and every device was signed out.",
        title: "Your password was changed",
        blocks: [
          paragraph("The password for your shop admin was changed, and every device was signed out."),
          details(alert, timeZone),
          info(IF_YOU),
          warning(`If you didn't do this, someone else may have changed it. ${LOCKED_OUT}`),
        ],
      };
    case "PASSWORD_RESET_ON_SERVER":
      return {
        ...base,
        subject: `Your ${admin} password was reset on the server`,
        preheader: "The admin password was set again with the server command.",
        title: "Your password was reset on the server",
        blocks: [
          paragraph(
            "The admin password was set again with the server command (pnpm admin:init --reset-password), and every device was signed out.",
          ),
          details(alert, timeZone),
          warning(SERVER_ACCESS),
        ],
      };
    case "TWO_FACTOR_ENABLED":
      return {
        ...base,
        subject: `Two-step sign-in is now on for the ${admin}`,
        preheader: "Signing in now needs a code from your authenticator app.",
        title: "Two-step sign-in is on",
        blocks: [
          paragraph(
            "Signing in to your shop admin now needs a code from your authenticator app after the password. Any other device that was signed in has been signed out.",
          ),
          details(alert, timeZone),
          info(IF_YOU),
          warning(`If you didn't do this, someone may be signed in to your admin. ${LOCKED_OUT}`),
        ],
      };
    case "TWO_FACTOR_DISABLED":
      return {
        ...base,
        subject: `Two-step sign-in was turned off for the ${admin}`,
        preheader: "Signing in now needs only the password.",
        title: "Two-step sign-in was turned off",
        blocks: [
          paragraph(
            "Signing in to your shop admin now needs only the password. Your recovery codes no longer work, and any other device that was signed in has been signed out.",
          ),
          details(alert, timeZone),
          info(IF_YOU),
          warning(`${CHANGE_PASSWORD} ${LOCKED_OUT}`),
        ],
      };
    case "TWO_FACTOR_RESET_ON_SERVER":
      return {
        ...base,
        subject: `Two-step sign-in was turned off on the server for the ${admin}`,
        preheader: "Two-step sign-in was turned off with the server command.",
        title: "Two-step sign-in was turned off on the server",
        blocks: [
          paragraph(
            "Two-step sign-in was turned off with the server command (pnpm admin:init --disable-two-step), and every device was signed out.",
          ),
          details(alert, timeZone),
          warning(SERVER_ACCESS),
        ],
      };
    case "RECOVERY_CODE_USED": {
      const left = alert.recoveryCodesLeft;
      return {
        ...base,
        subject: `A recovery code was used for the ${admin}`,
        preheader: "One of your recovery codes was used instead of a code from the app.",
        title: "A recovery code was used",
        blocks: [
          paragraph(
            alert.where === "settings"
              ? "One of your recovery codes was used in Settings instead of a code from your authenticator app."
              : alert.where === "refund"
                ? "One of your recovery codes was used to confirm a refund instead of a code from your authenticator app."
                : "One of your recovery codes was used to sign in to your shop admin instead of a code from your authenticator app.",
          ),
          details(alert, timeZone, left !== null ? [["Recovery codes left", String(left)]] : []),
          ...(left !== null && left <= 3
            ? [
                warning(
                  `Only ${left} recovery code${left === 1 ? "" : "s"} left: make new ones in Settings → Two-step sign-in.`,
                ),
              ]
            : []),
          info(IF_YOU),
          warning(`${CHANGE_PASSWORD} Then make new recovery codes: the old ones stop working.`),
        ],
      };
    }
    case "RECOVERY_CODES_REGENERATED":
      return {
        ...base,
        subject: `New recovery codes for the ${admin}`,
        preheader: "New recovery codes were made; the old ones no longer work.",
        title: "New recovery codes were made",
        blocks: [
          paragraph("New recovery codes were made for your shop admin. The old ones no longer work."),
          details(alert, timeZone),
          info(IF_YOU),
          warning(CHANGE_PASSWORD),
        ],
      };
    case "RAZORPAY_REFUND_STARTED": {
      const amount = alert.amount !== null ? formatINR(alert.amount) : "money";
      const order = alert.orderNumber ? ` for order ${alert.orderNumber}` : "";
      return {
        ...base,
        subject: `A refund of ${amount} was sent through Razorpay from the ${admin}`,
        preheader: "Money is going back to a customer through Razorpay.",
        title: "A refund was sent through Razorpay",
        blocks: [
          paragraph(
            `A refund of ${amount}${order} was sent through Razorpay from your shop admin. Razorpay returns the money to the customer's original payment method.`,
          ),
          details(alert, timeZone, paymentRows(alert)),
          info(IF_YOU),
          warning(
            `If you didn't do this, someone may be signed in to your admin. ${CHANGE_PASSWORD} Check your refunds in ${RAZORPAY_DASHBOARD} too.`,
          ),
        ],
      };
    }
    case "RAZORPAY_RECONCILIATION": {
      const day = alert.day ? formatDateOnly(alert.day) : "yesterday";
      const count = alert.count ?? alert.lines?.length ?? 0;
      const lines = alert.lines ?? [];
      return {
        ...base,
        subject: `${admin}: Razorpay and the shop differ for ${day}`,
        preheader: `The daily check found ${count} difference${count === 1 ? "" : "s"}.`,
        title: "Razorpay and the shop don't agree",
        blocks: [
          paragraph(
            `The daily check compared Razorpay's payments and refunds for ${day} with the shop's records. Anything a missed message from Razorpay would have recorded was recorded first. ${count === 1 ? "One thing still differs" : count > 1 ? `${count} things still differ` : "Some things still differ"}:`,
          ),
          { kind: "list", title: "What differs", items: lines },
          details(alert, timeZone, [
            ["Day checked", day],
            ["Differences", String(count)],
          ]),
          ...(count > lines.length
            ? [paragraph(`And ${count - lines.length} more: see Settings → Online payments in the admin.`)]
            : []),
          warning(
            `Open the orders named above, and compare with ${RAZORPAY_DASHBOARD}: Transactions → Payments and Refunds. A payment Razorpay has but the shop doesn't is recorded by “Check payment” on the order's payment link.`,
          ),
          info("Settings → Online payments shows the result of every daily check."),
        ],
      };
    }
    case "PAYMENT_PROBLEM": {
      const content = paymentProblemContent(alert, timeZone);
      return { ...base, ...content, subject: `${admin}: ${content.subject}` };
    }
    case "ORDER_CANCELLED_BY_CUSTOMER": {
      const order = alert.orderNumber ?? "a website order";
      const refunded = alert.amount !== null && alert.amount > 0 ? formatINR(alert.amount) : null;
      return {
        ...base,
        subject: `${admin}: order ${order} was cancelled by the customer`,
        preheader: "A customer cancelled their website order before it was packed.",
        title: "A customer cancelled an order",
        blocks: [
          paragraph(`The customer cancelled website order ${order} before it was packed. Its stock is back on sale.`),
          refunded
            ? info(
                `${refunded} is being refunded through Razorpay automatically; the customer gets an email once it goes through.`,
              )
            : info("Nothing was paid online, so there is nothing to refund."),
          ...(alert.detail ? [warning(alert.detail)] : []),
          details(alert, timeZone, paymentRows(alert)),
        ],
      };
    }
    case "RETURN_REQUESTED_BY_CUSTOMER": {
      const order = alert.orderNumber ?? "a website order";
      return {
        ...base,
        subject: `${admin}: a customer asked to return items from order ${order}`,
        preheader: "Accept or decline the return request on the order page.",
        title: "A customer asked for a return",
        blocks: [
          paragraph(`A customer asked to return items from website order ${order}.`),
          ...(alert.lines?.length ? [{ kind: "list", title: "What they asked", items: alert.lines } as Block] : []),
          details(alert, timeZone, alert.orderNumber ? [["Order", alert.orderNumber]] : []),
          info(
            "Open the order in the admin to see the photos and accept or decline the request. The customer is told either way.",
          ),
        ],
      };
    }
    case "AUTO_INVOICE_FAILED": {
      const order = alert.orderNumber ?? "a website order";
      return {
        ...base,
        subject: `${admin}: the invoice for order ${order} could not be issued`,
        preheader: "Issue it from the order page once the problem is fixed.",
        title: "An automatic invoice could not be issued",
        blocks: [
          paragraph(`The shop tried to issue the invoice of website order ${order} automatically, but could not.`),
          ...(alert.detail ? [warning(alert.detail)] : []),
          details(alert, timeZone, alert.orderNumber ? [["Order", alert.orderNumber]] : []),
          info(
            "Fix the cause (often the business details in Settings), then issue the invoice from the order page. The shop does not try again by itself.",
          ),
        ],
      };
    }
    case "CODE_EMAILS_HELD":
      return {
        ...base,
        subject: `${admin}: sign-in code emails were held back`,
        preheader: "More sign-in codes were asked for than the website ever lets through.",
        title: "Sign-in code emails were held back",
        blocks: [
          paragraph(
            "The website asked to email more sign-in codes than its own limits ever allow, so the extra ones were not sent. Codes go out through your shop's email account, and sending too many could get it blocked.",
          ),
          details(alert, timeZone, alert.count !== null ? [["Codes sent before the stop", String(alert.count)]] : []),
          warning(
            "The website app may have been tampered with. Tell the person who runs your server straight away; order emails keep going out as usual.",
          ),
          info(HOURLY),
        ],
      };
  }
}

/** The words of a PAYMENT_PROBLEM alert: what happened and what the owner should do. */
function paymentProblemContent(
  alert: SecurityAlert,
  timeZone: string,
): Pick<EmailContent, "subject" | "preheader" | "title" | "blocks"> {
  const amount = alert.amount !== null ? formatINR(alert.amount) : "a payment";
  const order = alert.orderNumber ?? "an order";
  const facts = details(alert, timeZone, paymentRows(alert));
  switch (alert.problem) {
    case "PAID_MORE_THAN_DUE":
      return {
        subject: `a Razorpay payment for order ${order} could not be recorded`,
        preheader: "A customer paid more than the order owes.",
        title: "A payment could not be recorded",
        blocks: [
          paragraph(
            `A customer paid ${amount} through Razorpay for order ${order}, but that is more than the order still owes, so it was not recorded on the order. The money is in your Razorpay account.`,
          ),
          facts,
          warning(
            `Check the order. If the customer paid too much, refund the payment in ${RAZORPAY_DASHBOARD}: Transactions → Payments.`,
          ),
        ],
      };
    case "PAID_AFTER_CANCELLATION":
      return {
        subject: `payment received for order ${order}, which is cancelled`,
        preheader: "A customer paid for an order that is cancelled or returned.",
        title: "Payment for a cancelled order",
        blocks: [
          paragraph(
            `A customer paid ${amount} through Razorpay for order ${order}, which is cancelled or returned. The payment is recorded on the order.`,
          ),
          facts,
          warning(
            "Unless you are keeping the order, refund the payment from the order page: Payments → Refund through Razorpay.",
          ),
        ],
      };
    case "LATE_PAYMENT_REFUNDED":
      return {
        subject: `a late payment for website order ${order} is being refunded`,
        preheader: "A customer paid for a website order after it was cancelled.",
        title: "Late payment refunded",
        blocks: [
          paragraph(
            `A customer paid ${amount} through Razorpay for website order ${order} after the order had been cancelled (it was not paid in time, or it was cancelled). The payment is recorded, and the shop is refunding it to the customer automatically; they get an email once the refund goes through.`,
          ),
          facts,
          warning(
            "Nothing to do unless the refund fails (you would get another email). The stock was released when the order was cancelled, so ask the customer to order again if they still want it.",
          ),
        ],
      };
    case "RECONCILIATION_FAILED":
      return {
        subject: "the daily check with Razorpay could not run",
        preheader: "The shop could not compare yesterday's payments with Razorpay.",
        title: "The daily check with Razorpay could not run",
        blocks: [
          paragraph(
            `The shop could not compare ${alert.day ? formatDateOnly(alert.day) : "yesterday"}'s Razorpay payments and refunds with its records, even after trying for hours. It keeps trying every 30 minutes.`,
          ),
          facts,
          warning(
            "If this keeps happening, check that the Razorpay keys on the server still work (Settings → Online payments) and that Razorpay is up.",
          ),
        ],
      };
    case "REFUND_FAILED":
      return {
        subject: `a Razorpay refund for order ${order} failed`,
        preheader: "Razorpay could not send the refund.",
        title: "A refund failed",
        blocks: [
          paragraph(`Razorpay could not refund ${amount} for order ${order}, so nothing was returned to the customer.`),
          facts,
          warning("Open the order to try again, or return the money another way and record that refund on the order."),
        ],
      };
    default:
      return {
        subject: alert.orderNumber
          ? `a message from Razorpay about order ${alert.orderNumber} could not be handled`
          : "a message from Razorpay could not be handled",
        preheader: "Check the order's payments.",
        title: "A message from Razorpay could not be handled",
        blocks: [
          paragraph(
            "Razorpay told the shop about a payment or a refund, but the shop could not handle the message, even after several tries.",
          ),
          facts,
          warning(
            `Open the order and press “Check payment” on its payment link (or “Check status” on the refund), or compare with ${RAZORPAY_DASHBOARD}.`,
          ),
        ],
      };
  }
}
