"use client";

import { PhoneCall, RefreshCw } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { ErrorState } from "@/components/shared/error-state";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { formatDateTime } from "@/lib/datetime";
import { apiSend, getErrorMessage } from "@/lib/http/client";
import type { OrderDetailDto, OrderInvoiceSummaryDto } from "@/modules/orders/orders.types";

import { Callout } from "./callout";
import { CustomerCard } from "./customer-card";
import { CustomerEmailsCard } from "./customer-emails-card";
import { CancelInvoiceDialog, InvoicePanel } from "./invoice-panel";
import { isNotFoundError, plural } from "./order-detail-rules";
import { OrderDetailSkeleton } from "./order-detail-skeleton";
import { OrderHeader } from "./order-header";
import { OrderItemsCard } from "./order-items-card";
import { OrderNotFound } from "./order-not-found";
import { PaymentsPanel } from "./payments-panel";
import { ReturnRequestsCard } from "./return-requests-card";
import { ReturnsPanel, showReturnsPanel } from "./returns-panel";
import { ShippingPanel } from "./shipping-panel";
import { StatusHistoryCard } from "./status-history-card";
import { useOrderDetail, useOrderMutation } from "./use-order-data";

/** Order detail page (client): loads the order and renders every panel; refreshes after each action. */
export function OrderDetailPage({ orderId }: { orderId: string }) {
  const query = useOrderDetail(orderId);

  if (!query.data) {
    if (query.isError) {
      if (isNotFoundError(query.error)) return <OrderNotFound />;
      return (
        <div className="flex flex-1 items-start justify-center pt-6 md:pt-12">
          <ErrorState
            className="max-w-xl"
            titleAs="h1"
            title="This order could not be loaded"
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            actions={
              <Button variant="ghost" asChild>
                <Link href={ROUTES.orders}>Go to all orders</Link>
              </Button>
            }
          />
        </div>
      );
    }
    return <OrderDetailSkeleton />;
  }

  return (
    <OrderDetailView
      order={query.data}
      refreshError={query.isRefetchError ? query.error : null}
      refreshing={query.isFetching}
      onRefresh={() => void query.refetch()}
    />
  );
}

function OrderDetailView({
  order,
  refreshError,
  refreshing,
  onRefresh,
}: {
  order: OrderDetailDto;
  refreshError: unknown;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <OrderHeader order={order} />
      {refreshError ? (
        <Callout
          tone="warning"
          role="alert"
          title="The latest changes could not be loaded"
          action={
            <Button size="sm" variant="outline" onClick={onRefresh} disabled={refreshing}>
              <RefreshCw className={refreshing ? "animate-spin" : undefined} aria-hidden="true" />
              Try again
            </Button>
          }
        >
          {getErrorMessage(refreshError)} The page shows the information loaded earlier.
        </Callout>
      ) : null}
      <OrderAlerts order={order} />

      {/* Mobile: one column in reading order (items, customer, payments, shipping…); desktop: two columns. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-3 lg:items-start">
        <div className="contents lg:col-span-2 lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
          <OrderItemsCard order={order} className="order-1" />
          <ShippingPanel order={order} className="order-4" />
          {order.returnRequests.total > 0 ? <ReturnRequestsCard order={order} className="order-6" /> : null}
          {showReturnsPanel(order) ? <ReturnsPanel order={order} className="order-6" /> : null}
          <StatusHistoryCard order={order} className="order-7" />
        </div>
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6">
          <CustomerCard order={order} className="order-2" />
          <PaymentsPanel order={order} className="order-3" />
          <InvoicePanel order={order} className="order-5" />
          <CustomerEmailsCard order={order} className="order-8" />
        </div>
      </div>
    </div>
  );
}

/** Page-level warnings that need the owner's attention. */
function OrderAlerts({ order }: { order: OrderDetailDto }) {
  // Kept outside the warning so the dialog stays mounted (and closes normally) once the refreshed order
  // no longer has an issued invoice.
  const [cancelTarget, setCancelTarget] = React.useState<OrderInvoiceSummaryDto | null>(null);
  // The ISSUED invoice comes with the order itself, so the warning never depends on the invoice list loading.
  const issued = order.invoice;
  const closedWithInvoice = (order.status === "CANCELLED" || order.status === "RETURNED") && issued !== null;
  const waitingReturns = order.returns.filter((record) => record.status === "REQUESTED");
  // Website cash on delivery: the website does not verify phone numbers yet, so the owner calls first.
  const phoneCheckPending =
    order.phoneCheck !== null && order.phoneCheck.checkedAt === null && order.status === "CONFIRMED";
  const markPhoneChecked = useOrderMutation(order.id, () =>
    apiSend<OrderDetailDto>("POST", `/orders/${order.id}/phone-check`),
  );
  const awaitingPayment = order.status === "AWAITING_PAYMENT";
  const expiredUnpaid = order.paymentExpiredAt !== null;
  const returnAsked = order.returnRequests.pending > 0;
  const anyAlert =
    closedWithInvoice ||
    waitingReturns.length > 0 ||
    phoneCheckPending ||
    awaitingPayment ||
    expiredUnpaid ||
    returnAsked;

  return (
    <>
      {anyAlert ? (
        <div className="flex flex-col gap-3">
          {phoneCheckPending ? (
            <Callout
              tone="warning"
              role="alert"
              title="Call the customer before packing"
              icon={PhoneCall}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={markPhoneChecked.isPending}
                  onClick={() =>
                    markPhoneChecked.mutate(undefined, {
                      onSuccess: () => toast.success("Phone checked: the order can now be packed."),
                      onError: (error) => toast.error(getErrorMessage(error)),
                    })
                  }
                >
                  Phone checked
                </Button>
              }
            >
              This cash on delivery order came from the website, which does not verify phone numbers yet. Call or
              WhatsApp {order.customer.name} on {order.customer.phone} to confirm it before you pack it. If it is not
              genuine, cancel the order.
            </Callout>
          ) : null}
          {returnAsked ? (
            <Callout
              tone="warning"
              role="alert"
              title="The customer asked for a return"
              action={
                <Button size="sm" variant="outline" asChild>
                  <a href="#return-requests">Review the request</a>
                </Button>
              }
            >
              Look at what they asked and their photos, then accept or decline the request. The customer is emailed
              either way.
            </Callout>
          ) : null}
          {awaitingPayment ? (
            <Callout tone="info" title="Waiting for the customer's online payment">
              The customer is paying for this order on the website. Its stock is held until{" "}
              {formatDateTime(order.paymentDueAt)}; if it is not paid by then, the order is cancelled by itself and the
              stock released. It shows in the orders list only under “Awaiting payment”.
            </Callout>
          ) : null}
          {expiredUnpaid ? (
            <Callout tone="info" title="Not paid in time">
              The customer did not pay for this website order in time, so it was cancelled and its stock released. It is
              left out of the orders list (choose “Cancelled” to see it) and the dashboard.
            </Callout>
          ) : null}
          {closedWithInvoice && issued ? (
            <Callout
              tone="warning"
              role="alert"
              title={`Invoice ${issued.invoiceNumber} is still issued`}
              action={
                <Button size="sm" variant="outline" onClick={() => setCancelTarget(issued)}>
                  Cancel invoice
                </Button>
              }
            >
              This order is {order.status === "CANCELLED" ? "cancelled" : "returned"}, but its invoice still counts as
              issued. Cancel the invoice if the sale should no longer appear in your records.
            </Callout>
          ) : null}
          {waitingReturns.length > 0 ? (
            <Callout
              tone="info"
              title={`${plural(waitingReturns.length, "return is", "returns are")} waiting to be received`}
              action={
                <Button size="sm" variant="outline" asChild>
                  <a href="#returns">Go to returns</a>
                </Button>
              }
            >
              When the parcel arrives, use “Receive &amp; inspect” to put good units back in stock.
            </Callout>
          ) : null}
        </div>
      ) : null}
      {cancelTarget ? (
        <CancelInvoiceDialog order={order} invoice={cancelTarget} onClose={() => setCancelTarget(null)} />
      ) : null}
    </>
  );
}
