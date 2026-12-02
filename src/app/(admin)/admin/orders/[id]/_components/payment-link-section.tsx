"use client";

import { Copy, Link2, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateTimeText } from "@/components/shared/date-time-text";
import { Money } from "@/components/shared/money";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend, getErrorMessage, isApiError } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import type { OrderPaymentsDto } from "@/modules/payments/payments.types";
import {
  PAYMENT_LINK_VALID_DAYS,
  paymentLinkBlockedReason,
  paymentLinkMessage,
  whatsappShareUrl,
} from "@/modules/razorpay/razorpay.rules";
import type { PaymentLinkDto } from "@/modules/razorpay/razorpay.types";

import { useOrderMutation } from "./use-order-data";

/**
 * Razorpay payment link of a prepaid order (docs/lifecycles.md §3): make one for the balance due, share
 * it on WhatsApp, check it, cancel it, and the earlier ones. Shown only where a link makes sense.
 */
export function PaymentLinkSection({ order, payments }: { order: OrderDetailDto; payments: OrderPaymentsDto }) {
  const open = payments.paymentLinks.find((link) => link.isOpen) ?? null;
  const earlier = payments.paymentLinks.filter((link) => link.id !== open?.id);
  const due = payments.summary.balanceDue;
  const blocked = paymentLinkBlockedReason({
    configured: payments.razorpay.configured,
    orderStatus: order.status,
    paymentMode: order.paymentMode,
    balanceDue: due,
    hasOpenLink: open !== null,
  });
  const linkable =
    order.paymentMode === "PREPAID" && due > 0 && order.status !== "CANCELLED" && order.status !== "RETURNED";
  if (!open && earlier.length === 0 && !linkable) return null;

  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-labelledby={`payment-link-${order.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`payment-link-${order.id}`} className="text-sm font-medium">
          Payment link
        </h3>
        {payments.razorpay.mode === "test" ? (
          <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
            Razorpay test mode: no real money
          </span>
        ) : null}
      </div>
      {open ? (
        <OpenLink order={order} link={open} />
      ) : blocked === null ? (
        <CreateLink order={order} amount={due} />
      ) : linkable ? (
        <p className="text-xs text-muted-foreground">{blocked}</p>
      ) : null}
      {earlier.length > 0 ? <EarlierLinks links={earlier} /> : null}
    </section>
  );
}

function CreateLink({ order, amount }: { order: OrderDetailDto; amount: number }) {
  const idempotency = useIdempotencyKey();
  const mutation = useOrderMutation(order.id, () =>
    apiSend<PaymentLinkDto>("POST", `/orders/${order.id}/payment-links`, undefined, {
      idempotencyKey: idempotency.key,
    }),
  );
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
      <p className="text-sm text-muted-foreground">
        Send the customer a Razorpay link for the {formatINR(amount)} due. They can pay by UPI, card or netbanking, and
        the payment is recorded here by itself.
      </p>
      <ConfirmDialog
        trigger={
          <Button size="sm" className="w-fit">
            <Link2 aria-hidden="true" />
            Create payment link
          </Button>
        }
        title={`Create a payment link for ${formatINR(amount)}?`}
        description={`Razorpay makes a link the customer can pay for ${PAYMENT_LINK_VALID_DAYS} days. You send it to them yourself, for example on WhatsApp.`}
        confirmLabel="Create link"
        pendingLabel="Creating…"
        cancelLabel="Not now"
        onConfirm={async () => {
          // An unanswered try keeps its key, so trying again finishes the same link instead of making a
          // second one; a refusal is final, so the next try is a new request.
          let link: PaymentLinkDto;
          try {
            link = await mutation.mutateAsync();
          } catch (error) {
            if (isApiError(error, "PROVIDER_ERROR")) idempotency.reset();
            throw error;
          }
          idempotency.reset();
          if (link.status === "ACTIVE") toast.success("Payment link created. Copy it or send it on WhatsApp.");
          else if (link.status === "PAID") toast.success("This link has already been paid.");
          else toast.message("Razorpay is still making the link. Check again in a minute.");
        }}
      />
    </div>
  );
}

function OpenLink({ order, link }: { order: OrderDetailDto; link: PaymentLinkDto }) {
  const settings = useBusinessSettings();
  const message = link.shortUrl
    ? paymentLinkMessage({
        shopName: settings.shopName,
        customerName: order.customer.name,
        orderNumber: order.orderNumber,
        amount: link.amount,
        url: link.shortUrl,
        expiresAt: link.expiresAt,
        timeZone: settings.timeZone,
      })
    : null;
  const check = useOrderMutation(order.id, () => apiSend<PaymentLinkDto>("POST", `/payment-links/${link.id}/check`));
  const cancel = useOrderMutation(order.id, () => apiSend<PaymentLinkDto>("POST", `/payment-links/${link.id}/cancel`));

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied.`);
    } catch {
      toast.error("Could not copy. Select the text and copy it yourself.");
    }
  }

  async function checkNow() {
    try {
      const after = await check.mutateAsync();
      if (after.status === "PAID") toast.success("Paid. The payment is now recorded on the order.");
      else if (after.isOpen) toast.message("Not paid yet.");
      else toast.message(`The link is now ${after.status.toLowerCase()}.`);
    } catch (error) {
      toast.error("The payment link could not be checked.", { description: getErrorMessage(error) });
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Money value={link.amount} className="text-sm font-semibold" />
        <StatusBadge kind="paymentLink" status={link.status} />
      </div>
      {link.shortUrl ? (
        <div className="flex min-w-0 items-center gap-2">
          <code
            className="min-w-0 flex-1 truncate rounded border bg-background px-2 py-1 text-sm"
            title={link.shortUrl}
          >
            {link.shortUrl}
          </code>
          <Button variant="outline" size="xs" onClick={() => void copy(link.shortUrl ?? "", "Link")}>
            <Copy aria-hidden="true" />
            Copy
          </Button>
        </div>
      ) : (
        <p className="text-xs">Razorpay has not confirmed the link yet. Press “Check payment” in a minute.</p>
      )}
      <p className="text-xs text-muted-foreground">
        Works until <DateTimeText value={link.expiresAt} />. When the customer pays, the payment is recorded here and
        they get the “payment received” email.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {message ? (
          <Button size="xs" asChild>
            <a href={whatsappShareUrl(order.customer.phone, message)} target="_blank" rel="noopener noreferrer">
              <Send aria-hidden="true" />
              Send on WhatsApp
            </a>
          </Button>
        ) : null}
        {message ? (
          <Button variant="outline" size="xs" onClick={() => void copy(message, "Message")}>
            <Copy aria-hidden="true" />
            Copy message
          </Button>
        ) : null}
        <Button variant="outline" size="xs" disabled={check.isPending} onClick={() => void checkNow()}>
          <RefreshCw aria-hidden="true" className={check.isPending ? "animate-spin" : undefined} />
          {check.isPending ? "Checking…" : "Check payment"}
        </Button>
        <ConfirmDialog
          trigger={
            <Button variant="ghost" size="xs" className="text-destructive hover:text-destructive">
              Cancel link
            </Button>
          }
          title="Cancel this payment link?"
          description="The customer can no longer pay with it. You can make a new link afterwards."
          confirmLabel="Cancel link"
          pendingLabel="Cancelling…"
          cancelLabel="Keep link"
          destructive
          onConfirm={async () => {
            const after = await cancel.mutateAsync();
            toast.success(after.status === "CANCELLED" ? "Payment link cancelled." : "The link is closed.");
          }}
        />
      </div>
    </div>
  );
}

function EarlierLinks({ links }: { links: PaymentLinkDto[] }) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Earlier payment links">
      {links.slice(0, 5).map((link) => (
        <li key={link.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
          <span className="min-w-0 break-words text-muted-foreground">
            <DateTimeText value={link.createdAt} /> · {link.referenceId}
            {link.failureReason ? ` · ${link.failureReason}` : null}
          </span>
          <span className="flex items-center gap-2">
            <Money value={link.amount} />
            <StatusBadge kind="paymentLink" status={link.status} />
          </span>
        </li>
      ))}
    </ul>
  );
}
