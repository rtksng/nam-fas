import { Mail, Phone, UserRound } from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { DateTimeText } from "@/components/shared/date-time-text";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { AddressBlock } from "./address-block";
import { Callout } from "./callout";

/** Customer snapshot, delivery and billing addresses, notes and the cancellation reason. */
export function CustomerCard({ order, className }: { order: OrderDetailDto; className?: string }) {
  const { customer } = order;
  return (
    <SectionCard
      id="customer"
      title="Customer"
      description="As recorded on this order."
      className={className}
      actions={
        <Button variant="ghost" size="sm" asChild>
          <Link href={`/admin/customers/${customer.id}`}>View customer</Link>
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5 text-sm">
          <Link
            href={`/admin/customers/${customer.id}`}
            className="inline-flex w-fit items-center gap-2 font-medium text-foreground underline-offset-4 hover:underline"
          >
            <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
            {customer.name}
          </Link>
          <a
            href={`tel:${customer.phone}`}
            className="inline-flex w-fit items-center gap-2 text-foreground underline-offset-4 hover:underline"
          >
            <Phone className="size-4 text-muted-foreground" aria-hidden="true" />
            {customer.phone}
          </a>
          {customer.email ? (
            <a
              href={`mailto:${customer.email}`}
              className="inline-flex w-fit items-center gap-2 break-all text-foreground underline-offset-4 hover:underline"
            >
              <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {customer.email}
            </a>
          ) : null}
        </div>

        <Separator />

        <Block title="Shipping address">
          <AddressBlock address={order.shippingAddress} />
        </Block>
        <Block title="Billing address">
          {order.billingAddress ? (
            <AddressBlock address={order.billingAddress} />
          ) : (
            <p className="text-sm text-muted-foreground">Same as shipping address</p>
          )}
        </Block>

        {order.customerNotes || order.internalNotes ? <Separator /> : null}
        {order.customerNotes ? (
          <Block title="Customer notes">
            <p className="text-sm break-words whitespace-pre-wrap">{order.customerNotes}</p>
          </Block>
        ) : null}
        {order.internalNotes ? (
          <Block title="Internal notes" hint="Only visible to you">
            <p className="text-sm break-words whitespace-pre-wrap">{order.internalNotes}</p>
          </Block>
        ) : null}

        {order.status === "CANCELLED" ? (
          <Callout tone="danger" title="Cancellation reason">
            <p className="break-words whitespace-pre-wrap">{order.cancellationReason ?? "No reason recorded."}</p>
            {order.cancelledAt ? (
              <p className="mt-1 text-xs text-red-900/80">
                Cancelled <DateTimeText value={order.cancelledAt} />
              </p>
            ) : null}
          </Callout>
        ) : null}
      </div>
    </SectionCard>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">
        {title}
        {hint ? <span className="font-normal"> · {hint}</span> : null}
      </h3>
      {children}
    </div>
  );
}
