"use client";

import { ArrowRight, Plus, RefreshCw, Undo2 } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateTimeText } from "@/components/shared/date-time-text";
import { ErrorState } from "@/components/shared/error-state";
import { PAYMENT_METHOD_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiSend, getErrorMessage } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import type { PaymentSummary } from "@/modules/payments/payments.rules";
import type { CodSettlementDto, PaymentDto, PaymentMutationResult } from "@/modules/payments/payments.types";
import { gatewayMethodLabel } from "@/modules/razorpay/razorpay.rules";
import type { GatewayRefundDto } from "@/modules/razorpay/razorpay.types";

import { recordPaymentBlockedReason } from "./order-detail-rules";
import { PaymentLinkSection } from "./payment-link-section";
import { RazorpayRefundDialog } from "./razorpay-refund-dialog";
import { RecordPaymentDialog } from "./record-payment-dialog";
import { RefundDialog } from "./refund-dialog";
import { useOrderMutation, useOrderPayments } from "./use-order-data";

const COD_SETTLEMENTS_HREF = "/admin/orders/cod-settlements";

/** Payment summary, payment records with refunds, COD settlements, and the payment actions. */
export function PaymentsPanel({ order, className }: { order: OrderDetailDto; className?: string }) {
  const query = useOrderPayments(order.id);
  const summary: PaymentSummary = query.data?.summary ?? order.paymentSummary;
  const hasOpenLink = query.data?.paymentLinks.some((link) => link.isOpen) ?? false;
  const blocked = recordPaymentBlockedReason(order.status, summary.balanceDue, hasOpenLink);
  const [recordOpen, setRecordOpen] = React.useState(false);
  const [refundPayment, setRefundPayment] = React.useState<PaymentDto | null>(null);
  const [refundOpen, setRefundOpen] = React.useState(false);
  const [razorpayRefundOpen, setRazorpayRefundOpen] = React.useState(false);
  const [voidPayment, setVoidPayment] = React.useState<PaymentDto | null>(null);
  const blockedId = `record-payment-blocked-${order.id}`;

  return (
    <SectionCard
      id="payments"
      title="Payments"
      className={className}
      actions={
        <Button
          size="sm"
          onClick={() => setRecordOpen(true)}
          disabled={blocked !== null}
          aria-describedby={blocked ? blockedId : undefined}
        >
          <Plus aria-hidden="true" />
          Record payment
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <PaymentSummaryList summary={summary} />
        {blocked ? (
          <p id={blockedId} className="text-xs text-muted-foreground">
            {blocked}
          </p>
        ) : null}

        {query.isPending ? (
          <div className="flex flex-col gap-2" role="status" aria-label="Loading payments">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : query.isError && !query.data ? (
          <ErrorState
            bordered={false}
            className="py-4"
            title="Payments could not be loaded"
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        ) : (
          <>
            <PaymentLinkSection order={order} payments={query.data} />
            <PaymentRecords
              orderId={order.id}
              payments={query.data.payments}
              codPending={
                order.paymentMode === "COD" &&
                (order.status === "PENDING" ||
                  order.status === "CONFIRMED" ||
                  order.status === "PACKED" ||
                  order.status === "SHIPPED")
              }
              onRefund={(payment) => {
                setRefundPayment(payment);
                // Without the keys (removed since), the money can still be returned another way and recorded.
                if (payment.canRefundThroughRazorpay && query.data.razorpay.configured) setRazorpayRefundOpen(true);
                else setRefundOpen(true);
              }}
              onVoid={setVoidPayment}
            />
            {query.data.codSettlements.length > 0 ? <CodSettlements settlements={query.data.codSettlements} /> : null}
          </>
        )}
      </div>

      <RecordPaymentDialog
        order={order}
        balanceDue={summary.balanceDue}
        open={recordOpen}
        onOpenChange={setRecordOpen}
      />
      <RefundDialog orderId={order.id} payment={refundPayment} open={refundOpen} onOpenChange={setRefundOpen} />
      <RazorpayRefundDialog
        orderId={order.id}
        payment={refundPayment}
        open={razorpayRefundOpen}
        onOpenChange={setRazorpayRefundOpen}
        onRecordInstead={() => setRefundOpen(true)}
      />
      {voidPayment ? (
        <VoidPaymentDialog orderId={order.id} payment={voidPayment} onClose={() => setVoidPayment(null)} />
      ) : null}
    </SectionCard>
  );
}

function PaymentSummaryList({ summary }: { summary: PaymentSummary }) {
  const rows: { label: string; value: React.ReactNode; strong?: boolean }[] = [
    { label: "Order total", value: <Money value={summary.grandTotal} /> },
    { label: "Paid", value: <Money value={summary.amountPaid} /> },
    ...(summary.amountRefunded > 0
      ? [
          { label: "Refunded", value: <Money value={summary.amountRefunded} negative /> },
          { label: "Net paid", value: <Money value={summary.netPaid} /> },
        ]
      : []),
    { label: "Balance due", value: <Money value={summary.balanceDue} />, strong: true },
  ];
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">Payment status</span>
        <StatusBadge kind="payment" status={summary.paymentStatus} />
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        {rows.map((row) => (
          <div
            key={row.label}
            className={
              row.strong ? "flex justify-between gap-3 border-t pt-1.5 font-semibold" : "flex justify-between gap-3"
            }
          >
            <dt className={row.strong ? undefined : "text-muted-foreground"}>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function PaymentRecords({
  orderId,
  payments,
  codPending,
  onRefund,
  onVoid,
}: {
  orderId: string;
  payments: PaymentDto[];
  /** Cash-on-delivery order that has not been delivered yet. */
  codPending: boolean;
  onRefund: (payment: PaymentDto) => void;
  onVoid: (payment: PaymentDto) => void;
}) {
  if (payments.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No payments recorded yet.
        {codPending
          ? " For cash on delivery, the payment is recorded automatically when the shipment is marked delivered."
          : null}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3" aria-label="Payment records">
      {payments.map((payment) => (
        <li
          key={payment.id}
          className={
            payment.status === "SUCCEEDED"
              ? "flex flex-col gap-2 rounded-lg border p-3"
              : "flex flex-col gap-2 rounded-lg border border-dashed p-3 text-muted-foreground"
          }
        >
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3">
            <div className="flex min-w-0 flex-col">
              <span className="text-sm font-medium text-foreground">
                {PAYMENT_METHOD_LABELS[payment.method]}
                {payment.gatewayMethod ? ` · ${gatewayMethodLabel(payment.gatewayMethod)}` : null}
              </span>
              <span className="text-xs break-words text-muted-foreground">
                <DateTimeText value={payment.paidAt} />
                {payment.transactionReference ? ` · Ref ${payment.transactionReference}` : null}
              </span>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Money
                value={payment.amount}
                className={payment.status === "SUCCEEDED" ? "font-semibold text-foreground" : "line-through"}
              />
              <StatusBadge kind="paymentRecord" status={payment.status} />
            </div>
          </div>
          {payment.isCodCollection ? (
            <p className="text-xs text-muted-foreground">
              Collected by the courier on delivery (recorded automatically).
            </p>
          ) : null}
          {payment.method === "RAZORPAY" ? (
            <p className="text-xs text-muted-foreground">
              Paid through the payment link and confirmed by Razorpay.
              {payment.gatewayFee !== null ? (
                <>
                  {" "}
                  Razorpay fee <Money value={payment.gatewayFee} />
                  {payment.gatewayTax ? (
                    <>
                      {" "}
                      (GST <Money value={payment.gatewayTax} /> included)
                    </>
                  ) : null}
                  .
                </>
              ) : null}
            </p>
          ) : null}
          {payment.notes ? <p className="text-xs break-words whitespace-pre-wrap">{payment.notes}</p> : null}
          {payment.status === "VOIDED" ? (
            <p className="text-xs">
              Voided {payment.voidedAt ? <DateTimeText value={payment.voidedAt} /> : null}
              {payment.voidReason ? `: ${payment.voidReason}` : null}
            </p>
          ) : null}
          {payment.refunds.length > 0 ? (
            <ul className="flex flex-col gap-1.5 border-t pt-2" aria-label="Refunds">
              {payment.refunds.map((refund) => (
                <li key={refund.id} className="flex flex-col gap-0.5 text-xs">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <Undo2 className="size-3.5" aria-hidden="true" />
                      Refund
                    </span>
                    <Money value={refund.amount} negative />
                  </span>
                  <span className="text-muted-foreground">
                    <DateTimeText value={refund.refundedAt} />
                    {refund.method ? ` · via ${PAYMENT_METHOD_LABELS[refund.method]}` : null}
                    {refund.reference ? ` · Ref ${refund.reference}` : null}
                  </span>
                  <span className="break-words text-foreground">{refund.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {payment.gatewayRefunds.length > 0 ? (
            <GatewayRefunds orderId={orderId} refunds={payment.gatewayRefunds} />
          ) : null}
          {payment.canRefund || payment.canVoid ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <span className="text-xs text-muted-foreground">
                {payment.canRefund ? (
                  <>
                    Refundable <Money value={payment.refundableAmount} />
                    {payment.pendingRefundAmount > 0 ? (
                      <>
                        {" "}
                        (<Money value={payment.pendingRefundAmount} /> more on its way back)
                      </>
                    ) : null}
                  </>
                ) : null}
              </span>
              <span className="flex gap-1.5">
                {payment.canRefund ? (
                  <Button variant="outline" size="xs" onClick={() => onRefund(payment)}>
                    Refund
                  </Button>
                ) : null}
                {payment.canVoid ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-destructive hover:text-destructive"
                    onClick={() => onVoid(payment)}
                  >
                    Void
                  </Button>
                ) : null}
              </span>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Refunds through Razorpay that are not recorded yet: on their way (with "Check status"), or failed. */
function GatewayRefunds({ orderId, refunds }: { orderId: string; refunds: GatewayRefundDto[] }) {
  return (
    <ul className="flex flex-col gap-1.5 border-t pt-2" aria-label="Refunds through Razorpay">
      {refunds.map((refund) => (
        <GatewayRefundRow key={refund.id} orderId={orderId} refund={refund} />
      ))}
    </ul>
  );
}

function GatewayRefundRow({ orderId, refund }: { orderId: string; refund: GatewayRefundDto }) {
  const check = useOrderMutation(orderId, () =>
    apiSend<GatewayRefundDto>("POST", `/gateway-refunds/${refund.id}/check`),
  );
  const waiting = refund.status === "REQUESTED" || refund.status === "PENDING";

  async function checkNow() {
    try {
      const after = await check.mutateAsync();
      if (after.status === "PROCESSED") toast.success("Refunded. It is now recorded on the order.");
      else if (after.status === "FAILED") toast.error("Razorpay could not send this refund.");
      else toast.message("Still on its way.");
    } catch (error) {
      toast.error("The refund could not be checked.", { description: getErrorMessage(error) });
    }
  }

  return (
    <li className="flex flex-col gap-0.5 text-xs">
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <Undo2 className="size-3.5" aria-hidden="true" />
          Refund through Razorpay
          <StatusBadge kind="gatewayRefund" status={refund.status} />
        </span>
        <Money value={refund.amount} negative={refund.status !== "FAILED"} muted={refund.status === "FAILED"} />
      </span>
      <span className="text-muted-foreground">
        Started <DateTimeText value={refund.createdAt} />
        {refund.razorpayRefundId ? ` · Ref ${refund.razorpayRefundId}` : null}
        {refund.external ? " · made in the Razorpay Dashboard" : null}
      </span>
      <span className="break-words text-foreground">{refund.reason}</span>
      {refund.failureReason ? <span className="break-words text-destructive">{refund.failureReason}</span> : null}
      {waiting ? (
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">
            {refund.status === "REQUESTED"
              ? "Razorpay has not confirmed it yet; the shop keeps trying."
              : "Razorpay is sending the money; it is recorded here once done."}
          </span>
          <Button variant="outline" size="xs" disabled={check.isPending} onClick={() => void checkNow()}>
            <RefreshCw aria-hidden="true" className={check.isPending ? "animate-spin" : undefined} />
            {check.isPending ? "Checking…" : "Check status"}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

function CodSettlements({ settlements }: { settlements: CodSettlementDto[] }) {
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <h3 className="text-sm font-medium">Cash on delivery settlement</h3>
      <p className="text-xs text-muted-foreground">
        Money the courier collected is yours only after they send it to you.
      </p>
      <ul className="flex flex-col gap-2">
        {settlements.map((settlement) => (
          <li key={settlement.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {settlement.courierName}
                {settlement.awbNumber ? ` · AWB ${settlement.awbNumber}` : null}
              </span>
              <StatusBadge kind="codSettlement" status={settlement.status} />
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">Collected</dt>
              <dd className="text-right">
                <Money value={settlement.collectedAmount} />
              </dd>
              <dt className="text-muted-foreground">Received from courier</dt>
              <dd className="text-right">
                <Money value={settlement.settledAmount} />
              </dd>
              {settlement.deductionAmount > 0 ? (
                <>
                  <dt className="text-muted-foreground">Courier deductions</dt>
                  <dd className="text-right">
                    <Money value={settlement.deductionAmount} negative />
                  </dd>
                </>
              ) : null}
              <dt className="font-medium">Still to receive</dt>
              <dd className="text-right font-medium">
                <Money value={settlement.pendingAmount} />
              </dd>
            </dl>
          </li>
        ))}
      </ul>
      <Button variant="link" size="sm" className="h-auto w-fit px-0" asChild>
        <Link href={COD_SETTLEMENTS_HREF}>
          Manage COD settlements
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </div>
  );
}

function VoidPaymentDialog({
  orderId,
  payment,
  onClose,
}: {
  orderId: string;
  payment: PaymentDto;
  onClose: () => void;
}) {
  const mutation = useOrderMutation(orderId, (reason: string) =>
    apiSend<PaymentMutationResult>("POST", `/payments/${payment.id}/void`, { reason }),
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Void the ${formatINR(payment.amount)} ${PAYMENT_METHOD_LABELS[payment.method]} payment?`}
      description="Use this only when the payment was recorded by mistake. The record stays visible as “Voided” but no longer counts as paid. This cannot be undone."
      confirmLabel="Void payment"
      pendingLabel="Voiding…"
      cancelLabel="Keep payment"
      destructive
      reason={{
        label: "Reason",
        placeholder: "e.g. Recorded twice by mistake",
        required: true,
        minLength: 3,
        maxLength: 500,
      }}
      onConfirm={async ({ reason }) => {
        await mutation.mutateAsync(reason);
        toast.success("Payment voided.");
      }}
    />
  );
}
