"use client";

import { CreditCard, FileDown, RotateCcw, XCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { payWithRazorpay } from "@/components/store/razorpay";
import { Button } from "@/components/ui/button";
import { getErrorMessage, needsSignIn, signInHref, storeSend } from "@/lib/http/store-client";
import { formatPrice } from "@/lib/store/format";
import type { CheckoutPaymentDto, CustomerOrderDto } from "@/modules/checkout/checkout.types";

import { ReturnRequestForm } from "./return-request-form";

/** What the customer can do with an order now: pay, cancel, download the invoice, ask for a return. */
export function OrderActions({
  order,
  paymentDueLabel,
  openReturn = false,
}: {
  order: CustomerOrderDto;
  /** When an unpaid order must be paid by, written by the server (dates read the same on both sides). */
  paymentDueLabel: string | null;
  openReturn?: boolean;
}) {
  const router = useRouter();
  const [paying, setPaying] = React.useState(false);
  const [returning, setReturning] = React.useState(openReturn && order.actions.canRequestReturn);
  const { actions } = order;

  async function pay() {
    setPaying(true);
    try {
      const payment = await storeSend<CheckoutPaymentDto>("POST", `/api/customer/orders/${order.id}/pay`);
      const paid = await payWithRazorpay(payment, (message) => toast.error(message));
      if (paid) {
        await storeSend("POST", `/api/customer/orders/${order.id}/pay/verify`, {
          razorpayOrderId: paid.razorpay_order_id,
          razorpayPaymentId: paid.razorpay_payment_id,
          razorpaySignature: paid.razorpay_signature,
        });
        toast.success("Payment received: your order is confirmed.");
        router.replace(`/account/orders/${order.id}?placed=1`);
        router.refresh();
      }
    } catch (error) {
      if (needsSignIn(error)) router.push(signInHref(`/account/orders/${order.id}`));
      else toast.error(getErrorMessage(error));
      router.refresh();
    } finally {
      setPaying(false);
    }
  }

  async function cancel({ reason }: { reason: string }) {
    await storeSend("POST", `/api/customer/orders/${order.id}/cancel`, reason ? { reason } : {});
    toast.success(order.totals.paid > 0 ? "Order cancelled. Your refund is on its way." : "Order cancelled.");
    router.refresh();
  }

  const any = actions.canPay || actions.canCancel || actions.canRequestReturn || order.invoice !== null;
  if (!any && !returning) return null;

  return (
    <div className="flex flex-col gap-4">
      {actions.canPay ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            <p className="font-semibold text-amber-950">Waiting for your payment</p>
            <p className="text-amber-900">
              {paymentDueLabel
                ? `Pay ${formatPrice(order.totals.total)} by ${paymentDueLabel}, or the order is cancelled and its sarees go back on sale.`
                : `Pay ${formatPrice(order.totals.total)} to confirm your order.`}
            </p>
          </div>
          <Button
            size="lg"
            className="h-12 px-7 text-sm tracking-[0.04em]"
            onClick={() => void pay()}
            disabled={paying}
          >
            <CreditCard aria-hidden="true" />
            {paying ? "Opening…" : "Pay now"}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {order.invoice ? (
          <Button asChild variant="outline" className="bg-transparent">
            <a href={`/api/customer/orders/${order.id}/invoice`} download>
              <FileDown aria-hidden="true" />
              Download invoice
            </a>
          </Button>
        ) : null}
        {actions.canRequestReturn && !returning ? (
          <Button variant="outline" className="bg-transparent" onClick={() => setReturning(true)}>
            <RotateCcw aria-hidden="true" />
            Ask for a return
          </Button>
        ) : null}
        {actions.canCancel ? (
          <ConfirmDialog
            contentClassName="store-root"
            trigger={
              <Button variant="outline" className="bg-transparent text-destructive hover:text-destructive">
                <XCircle aria-hidden="true" />
                Cancel order
              </Button>
            }
            title="Cancel this order?"
            description={
              order.totals.paid > 0
                ? `The sarees go back on sale and the ${formatPrice(order.totals.paid)} you paid is refunded in full to the way you paid.`
                : "The sarees go back on sale. This cannot be undone."
            }
            confirmLabel="Cancel order"
            cancelLabel="Keep my order"
            destructive
            reason={{ label: "Why are you cancelling? (optional)", required: false, maxLength: 300 }}
            onConfirm={cancel}
          />
        ) : null}
      </div>
      {returning ? <ReturnRequestForm order={order} onClose={() => setReturning(false)} /> : null}
    </div>
  );
}
