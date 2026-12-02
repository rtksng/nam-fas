"use client";

import {
  Ban,
  ChevronDown,
  CircleCheck,
  ClipboardCheck,
  NotebookPen,
  PackageCheck,
  Pencil,
  Printer,
  Truck,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { DateTimeText } from "@/components/shared/date-time-text";
import { ORDER_SOURCE_LABELS, PAYMENT_MODE_LABELS } from "@/components/shared/labels";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ROUTES } from "@/config/constants";
import { apiUrl } from "@/lib/http/client";
import { canPrintPackingSlip } from "@/modules/invoices/invoices.rules";
import type { ManualStatusTarget } from "@/modules/orders/orders.rules";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { EditOrderDialog, type EditOrderMode } from "./edit-order-dialog";
import { planStatusActions, statusActionCopy } from "./order-detail-rules";
import { StatusChangeDialog } from "./status-change-dialog";

const STATUS_ICONS: Record<ManualStatusTarget, LucideIcon> = {
  CONFIRMED: ClipboardCheck,
  PACKED: PackageCheck,
  SHIPPED: Truck,
  DELIVERED: CircleCheck,
  CANCELLED: Ban,
};

/** Page header: order number, statuses, when/where it was placed, and the order-level actions. */
export function OrderHeader({ order }: { order: OrderDetailDto }) {
  const [statusTarget, setStatusTarget] = React.useState<ManualStatusTarget | null>(null);
  const [editMode, setEditMode] = React.useState<EditOrderMode | null>(null);
  // Remembered separately so the dialog keeps its content while it animates closed.
  const [lastEditMode, setLastEditMode] = React.useState<EditOrderMode>("addresses");

  const plan = planStatusActions(order.status, order.allowedTransitions);
  const packingSlip = canPrintPackingSlip(order.status);
  const openEdit = (mode: EditOrderMode) => {
    setLastEditMode(mode);
    setEditMode(mode);
  };

  let editAction: React.ReactNode = null;
  if (order.editability.items) {
    editAction = (
      <Button variant="outline" asChild>
        <Link href={`/admin/orders/${order.id}/edit`}>
          <Pencil aria-hidden="true" />
          Edit order
        </Link>
      </Button>
    );
  } else if (order.editability.addresses) {
    editAction = (
      <Button variant="outline" onClick={() => openEdit("addresses")}>
        <Pencil aria-hidden="true" />
        Edit order
      </Button>
    );
  } else if (order.editability.internalNotes) {
    editAction = (
      <Button variant="outline" onClick={() => openEdit("notes")}>
        <NotebookPen aria-hidden="true" />
        Edit notes
      </Button>
    );
  }

  const actions = (
    <>
      {plan.primary.map((target, index) => {
        const Icon = STATUS_ICONS[target];
        return (
          <Button key={target} variant={index === 0 ? "default" : "outline"} onClick={() => setStatusTarget(target)}>
            <Icon aria-hidden="true" />
            {statusActionCopy(target, order).label}
          </Button>
        );
      })}
      {editAction}
      {packingSlip ? (
        <Button variant="outline" asChild>
          <a href={apiUrl(`/orders/${order.id}/packing-slip`)} target="_blank" rel="noopener noreferrer">
            <Printer aria-hidden="true" />
            Packing slip
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </Button>
      ) : null}
      {plan.menu.length > 0 ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline">
              More actions
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-64">
            {plan.menu.map((target) => {
              const Icon = STATUS_ICONS[target];
              const destructive = target === "CANCELLED";
              return (
                <React.Fragment key={target}>
                  {destructive && plan.menu.length > 1 ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem
                    variant={destructive ? "destructive" : "default"}
                    onSelect={() => setStatusTarget(target)}
                  >
                    <Icon aria-hidden="true" />
                    {statusActionCopy(target, order).label}
                  </DropdownMenuItem>
                </React.Fragment>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );

  return (
    <>
      <PageHeader
        title={order.orderNumber}
        breadcrumbs={[{ label: "Orders", href: ROUTES.orders }, { label: order.orderNumber }]}
        back={{ href: ROUTES.orders, label: "All orders" }}
        meta={<StatusBadge kind="order" status={order.status} />}
        description={<HeaderDetails order={order} />}
        actions={actions}
      />
      {statusTarget ? (
        <StatusChangeDialog
          key={statusTarget}
          order={order}
          target={statusTarget}
          onClose={() => setStatusTarget(null)}
        />
      ) : null}
      <EditOrderDialog
        order={order}
        mode={editMode ?? lastEditMode}
        open={editMode !== null}
        onOpenChange={(open) => {
          if (!open) setEditMode(null);
        }}
      />
    </>
  );
}

function HeaderDetails({ order }: { order: OrderDetailDto }) {
  return (
    <div className="flex flex-col gap-2.5 pt-0.5">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          Placed <DateTimeText value={order.placedAt} className="text-foreground" />
        </span>
        <span aria-hidden="true">·</span>
        <span>{ORDER_SOURCE_LABELS[order.source]}</span>
        <span aria-hidden="true">·</span>
        <span>{PAYMENT_MODE_LABELS[order.paymentMode]}</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="inline-flex items-center gap-1.5">
          Payment <StatusBadge kind="payment" status={order.paymentStatus} />
        </span>
        <span className="inline-flex items-center gap-1.5">
          Shipment{" "}
          {order.shipmentStatus ? (
            <StatusBadge kind="shipment" status={order.shipmentStatus} />
          ) : (
            <span className="text-foreground">Not created</span>
          )}
        </span>
      </div>
    </div>
  );
}
