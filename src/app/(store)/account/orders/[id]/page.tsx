import { CheckCircle2, ExternalLink, Truck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { AccountNav } from "@/components/store/account/account-nav";
import { OrderActions } from "@/components/store/orders/order-actions";
import { OrderStatusBadge } from "@/components/store/orders/order-status-badge";
import { PageContainer } from "@/components/store/section-heading";
import { NotFoundError } from "@/lib/errors";
import { requireCustomerPage } from "@/lib/store/customer-page";
import { formatPrice, formatShopDate, formatShopDateTime, formatShopPhone } from "@/lib/store/format";
import { RETURN_STATUS_TEXT, SHIPMENT_STATUS_TEXT, STEP_TEXT } from "@/lib/store/order-labels";
import { idSchema } from "@/lib/validation/common";
import type { CustomerOrderDto } from "@/modules/checkout/checkout.types";
import { getMyOrder } from "@/modules/checkout/customer-orders.service";
import type { CustomerPrincipal } from "@/modules/customer-accounts/customer-accounts.types";
import {
  RETURN_REQUEST_REASON_LABELS,
  RETURN_REQUEST_STATUS_LABELS,
} from "@/modules/return-requests/return-requests.rules";

export const metadata: Metadata = { title: "Order", robots: { index: false, follow: false } };

async function findOrder(customer: CustomerPrincipal, id: string): Promise<CustomerOrderDto | null> {
  if (!idSchema.safeParse(id).success) return null;
  try {
    return await getMyOrder(customer, id);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

function MoneyRow({
  label,
  value,
  strong = false,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: string;
}) {
  return (
    <div
      className={`flex justify-between gap-4 ${strong ? "border-t pt-2 text-base font-semibold" : ""} ${tone ?? ""}`}
    >
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

/** One of the customer's orders: where it stands, what was ordered, and what can be done now. */
export default async function MyOrderPage({ params, searchParams }: PageProps<"/account/orders/[id]">) {
  await connection();
  const { id } = await params;
  const customer = await requireCustomerPage(`/account/orders/${id}`);
  const order = await findOrder(customer, id);
  if (!order) notFound();
  const query = await searchParams;
  const justPlaced = query.placed === "1" && order.status !== "AWAITING_PAYMENT" && order.status !== "CANCELLED";
  const itemName = new Map(
    order.items.map((item) => [
      item.id,
      item.variantName ? `${item.productName} (${item.variantName})` : item.productName,
    ]),
  );
  const address = order.shippingAddress;

  return (
    <PageContainer className="flex max-w-4xl flex-col gap-6 py-10">
      <h1 className="sr-only">Order {order.orderNumber}</h1>
      <AccountNav current="orders" />
      <Link href="/account/orders" className="text-sm text-muted-foreground hover:text-foreground">
        ← All orders
      </Link>

      {justPlaced ? (
        <div role="status" className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
          <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-700" aria-hidden="true" />
          <div className="text-sm text-emerald-950">
            <p className="font-heading text-2xl font-semibold">Thank you! Your order is placed.</p>
            <p>
              We have emailed you the details.{" "}
              {order.paymentMode === "COD"
                ? "We may call you to confirm it before we pack it. Please keep the amount ready for the courier."
                : "We will email you again when it ships."}
            </p>
          </div>
        </div>
      ) : null}

      <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <p className="font-heading text-3xl font-semibold">{order.orderNumber}</p>
            <p className="text-sm text-muted-foreground">
              Placed {formatShopDateTime(order.placedAt)} ·{" "}
              {order.paymentMode === "COD" ? "Cash on delivery" : "Online payment"}
            </p>
          </div>
          <OrderStatusBadge status={order.status} className="text-sm" />
        </div>
        {order.timeline.length > 0 ? (
          <ol className="flex flex-col gap-0 sm:flex-row sm:flex-wrap sm:gap-y-3" aria-label="Progress">
            {order.timeline.map((step, index) => (
              <li key={step.step} className="flex items-center gap-2 text-sm">
                {index > 0 ? <span className="mx-2 hidden h-px w-8 bg-store-gold sm:block" aria-hidden="true" /> : null}
                <span className="flex size-2.5 rounded-full bg-primary" aria-hidden="true" />
                <span className="font-medium">{STEP_TEXT[step.step]}</span>
                <span className="text-muted-foreground">{formatShopDate(step.at)}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      <OrderActions
        order={order}
        paymentDueLabel={order.paymentDueAt ? formatShopDateTime(order.paymentDueAt) : null}
        openReturn={query.return === "1"}
      />

      {order.shipment ? (
        <section className="flex flex-col gap-3 rounded-2xl border bg-card p-5 sm:p-6">
          <h2 className="flex items-center gap-2 font-heading text-2xl font-semibold">
            <Truck className="size-5 text-primary" aria-hidden="true" />
            Delivery
          </h2>
          <p className="text-sm">
            <span className="font-medium">{SHIPMENT_STATUS_TEXT[order.shipment.status]}</span>
            <span className="text-muted-foreground">
              {" "}
              · {order.shipment.courierName}
              {order.shipment.trackingNumber ? ` · Tracking ${order.shipment.trackingNumber}` : ""}
            </span>
          </p>
          {order.shipment.trackingUrl ? (
            <a
              href={order.shipment.trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
            >
              Track with the courier
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </section>
      ) : null}

      <div className="grid gap-6 md:grid-cols-[1.4fr_1fr]">
        <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6">
          <h2 className="text-2xl">Items</h2>
          <ul className="flex flex-col divide-y">
            {order.items.map((item) => (
              <li key={item.id} className="flex justify-between gap-4 py-3 text-sm first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="font-medium">{item.productName}</p>
                  <p className="text-muted-foreground">
                    {item.variantName ? `${item.variantName} · ` : ""}
                    {item.quantity} × {formatPrice(item.unitPrice)}
                  </p>
                </div>
                <span className="shrink-0 font-medium tabular-nums">{formatPrice(item.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <dl className="flex flex-col gap-1.5 border-t pt-4 text-sm">
            <MoneyRow label="Sarees" value={formatPrice(order.totals.items)} />
            {order.totals.discount > 0 ? (
              <MoneyRow label="Discount" value={`− ${formatPrice(order.totals.discount)}`} tone="text-emerald-700" />
            ) : null}
            <MoneyRow
              label="Delivery"
              value={order.totals.delivery > 0 ? formatPrice(order.totals.delivery) : "Free"}
            />
            {order.totals.codFee > 0 ? (
              <MoneyRow label="Cash on delivery fee" value={formatPrice(order.totals.codFee)} />
            ) : null}
            <MoneyRow label="Total" value={formatPrice(order.totals.total)} strong />
            {order.totals.paid > 0 ? <MoneyRow label="Paid" value={formatPrice(order.totals.paid)} /> : null}
            {order.totals.refunded > 0 ? (
              <MoneyRow label="Refunded" value={formatPrice(order.totals.refunded)} tone="text-emerald-700" />
            ) : null}
            {order.totals.refunding > 0 ? (
              <MoneyRow label="Refund on its way" value={formatPrice(order.totals.refunding)} tone="text-emerald-700" />
            ) : null}
          </dl>
        </section>
        <div className="flex flex-col gap-6">
          {address ? (
            <section className="flex flex-col gap-2 rounded-2xl border bg-card p-5 text-sm sm:p-6">
              <h2 className="text-2xl">Delivering to</h2>
              <p className="font-medium">{address.name}</p>
              <p className="text-muted-foreground">
                {[address.line1, address.line2, address.landmark].filter(Boolean).join(", ")}
                <br />
                {address.city}, {address.state} {address.pincode}
              </p>
              {address.phone ? <p className="text-muted-foreground">{formatShopPhone(address.phone)}</p> : null}
            </section>
          ) : null}
          {order.customerNotes ? (
            <section className="flex flex-col gap-2 rounded-2xl border bg-card p-5 text-sm sm:p-6">
              <h2 className="text-2xl">Your note</h2>
              <p className="whitespace-pre-line text-muted-foreground">{order.customerNotes}</p>
            </section>
          ) : null}
        </div>
      </div>

      {order.returnRequests.length > 0 || order.returns.length > 0 ? (
        <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6">
          <h2 className="text-2xl">Returns</h2>
          <ul className="flex flex-col gap-4">
            {order.returnRequests.map((request) => (
              <li key={request.id} className="flex flex-col gap-2 rounded-xl border p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{RETURN_REQUEST_REASON_LABELS[request.reason]}</span>
                  <span className="bg-muted px-2 py-0.5 text-xs">{RETURN_REQUEST_STATUS_LABELS[request.status]}</span>
                  <span className="text-muted-foreground">asked {formatShopDate(request.createdAt)}</span>
                </div>
                <p className="text-muted-foreground">
                  {request.items
                    .map((item) => `${itemName.get(item.orderItemId) ?? "Item"} × ${item.quantity}`)
                    .join(", ")}
                </p>
                {request.details ? <p className="whitespace-pre-line">{request.details}</p> : null}
                {request.photoIds.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {request.photoIds.map((photoId, index) => (
                      // eslint-disable-next-line @next/next/no-img-element -- the customer's own private photo, served by the customer API
                      <img
                        key={photoId}
                        src={`/api/customer/orders/${order.id}/return-requests/${request.id}/photos/${photoId}`}
                        alt={`Your photo ${index + 1}`}
                        className="size-16 rounded-lg border object-cover"
                        loading="lazy"
                      />
                    ))}
                  </div>
                ) : null}
                {request.status === "DECLINED" && request.decisionNote ? (
                  <p className="rounded-lg bg-muted px-3 py-2">Our reply: {request.decisionNote}</p>
                ) : null}
                {request.status === "APPROVED" ? (
                  <p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                    Accepted: we will arrange the pickup or tell you where to send the parcel.
                  </p>
                ) : null}
              </li>
            ))}
            {order.returns.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-4 text-sm">
                <span className="font-medium">{RETURN_STATUS_TEXT[entry.status]}</span>
                <span className="text-muted-foreground">
                  {entry.items
                    .map((item) => `${itemName.get(item.orderItemId) ?? "Item"} × ${item.quantity}`)
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-sm text-muted-foreground">
        Questions about this order?{" "}
        <Link
          href="/contact"
          className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
        >
          Contact us
        </Link>{" "}
        and mention {order.orderNumber}.
      </p>
    </PageContainer>
  );
}
