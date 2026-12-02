"use client";

import { PackageOpen, Undo2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateTimeText } from "@/components/shared/date-time-text";
import { RETURN_TYPE_LABELS } from "@/components/shared/labels";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiSend } from "@/lib/http/client";
import type { OrderDetailDto, OrderReturnDto, OrderReturnResultDto } from "@/modules/orders/orders.types";

import { ReceiveReturnDialog } from "./receive-return-dialog";
import { itemTitle, plural } from "./order-detail-rules";
import { RecordReturnDialog, type ReturnKind } from "./record-return-dialog";
import { useOrderMutation } from "./use-order-data";

/** True when the returns section is relevant for this order (returns exist or can be recorded). */
export function showReturnsPanel(order: OrderDetailDto): boolean {
  return (
    order.returns.length > 0 ||
    order.returnOptions.customerReturn ||
    order.returnOptions.rto ||
    order.status === "SHIPPED" ||
    order.status === "DELIVERED" ||
    order.status === "RETURNED"
  );
}

/** Customer returns and returns to origin: record, receive & inspect, cancel. */
export function ReturnsPanel({ order, className }: { order: OrderDetailDto; className?: string }) {
  const [recordType, setRecordType] = React.useState<ReturnKind | null>(null);
  const [lastRecordType, setLastRecordType] = React.useState<ReturnKind>("CUSTOMER_RETURN");
  const [receiveTarget, setReceiveTarget] = React.useState<OrderReturnDto | null>(null);
  const [receiveOpen, setReceiveOpen] = React.useState(false);
  const [cancelTarget, setCancelTarget] = React.useState<OrderReturnDto | null>(null);
  const openRecord = (type: ReturnKind) => {
    setLastRecordType(type);
    setRecordType(type);
  };

  return (
    <SectionCard
      id="returns"
      title="Returns"
      className={className}
      actions={
        order.returnOptions.customerReturn || order.returnOptions.rto ? (
          <>
            {order.returnOptions.customerReturn ? (
              <Button size="sm" variant="outline" onClick={() => openRecord("CUSTOMER_RETURN")}>
                <Undo2 aria-hidden="true" />
                Record customer return
              </Button>
            ) : null}
            {order.returnOptions.rto ? (
              <Button size="sm" variant="outline" onClick={() => openRecord("RTO")}>
                <Undo2 aria-hidden="true" />
                Record return to origin
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Stock is restored only after a returned parcel is received and inspected; damaged units never become sellable.
          Refunds are recorded separately in Payments.
        </p>
        {order.returns.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {order.returnOptions.customerReturn
              ? "No returns recorded. If the customer sends items back, record a customer return."
              : order.returnOptions.rto
                ? "No returns recorded. If the courier brings the parcel back, record a return to origin."
                : "No returns recorded."}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {order.returns.map((record) => (
              <ReturnCard
                key={record.id}
                record={record}
                onReceive={() => {
                  setReceiveTarget(record);
                  setReceiveOpen(true);
                }}
                onCancel={() => setCancelTarget(record)}
              />
            ))}
          </ul>
        )}
      </div>

      <RecordReturnDialog
        order={order}
        type={recordType ?? lastRecordType}
        open={recordType !== null}
        onOpenChange={(open) => {
          if (!open) setRecordType(null);
        }}
      />
      <ReceiveReturnDialog orderId={order.id} record={receiveTarget} open={receiveOpen} onOpenChange={setReceiveOpen} />
      {cancelTarget ? (
        <CancelReturnDialog orderId={order.id} record={cancelTarget} onClose={() => setCancelTarget(null)} />
      ) : null}
    </SectionCard>
  );
}

function ReturnCard({
  record,
  onReceive,
  onCancel,
}: {
  record: OrderReturnDto;
  onReceive: () => void;
  onCancel: () => void;
}) {
  const received = record.status === "RECEIVED";
  const units = record.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <li
      className={
        record.status === "CANCELLED"
          ? "flex flex-col gap-3 rounded-lg border border-dashed p-3 text-muted-foreground"
          : "flex flex-col gap-3 rounded-lg border p-3"
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="font-medium">
            {RETURN_TYPE_LABELS[record.type]}
          </Badge>
          <StatusBadge kind="return" status={record.status} />
          <span className="text-xs text-muted-foreground">{plural(units, "unit")}</span>
        </div>
        <span className="text-xs text-muted-foreground">
          Recorded <DateTimeText value={record.requestedAt} />
        </span>
      </div>
      <p className="text-sm break-words">
        <span className="text-muted-foreground">Reason: </span>
        {record.reason}
      </p>
      <ul className="flex flex-col divide-y rounded-md bg-muted/30 text-sm">
        {record.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2">
            <span className="min-w-0 break-words">
              {itemTitle(item)} <span className="text-xs text-muted-foreground">· SKU {item.sku}</span>
            </span>
            <span className="flex flex-wrap gap-x-3 text-xs tabular-nums">
              <span>{plural(item.quantity, "unit")}</span>
              {received ? (
                <>
                  <span className="text-emerald-700">{item.restockedQuantity} back in stock</span>
                  <span className={item.damagedQuantity > 0 ? "text-red-700" : "text-muted-foreground"}>
                    {item.damagedQuantity} damaged
                  </span>
                </>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {record.notes ? (
        <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{record.notes}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {record.receivedAt ? (
            <>
              Received and inspected <DateTimeText value={record.receivedAt} />
            </>
          ) : record.cancelledAt ? (
            <>
              Cancelled <DateTimeText value={record.cancelledAt} />
            </>
          ) : (
            "Waiting for the parcel — stock is restored after inspection."
          )}
        </span>
        {record.status === "REQUESTED" ? (
          <span className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onReceive}>
              <PackageOpen aria-hidden="true" />
              Receive &amp; inspect
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={onCancel}
            >
              Cancel return
            </Button>
          </span>
        ) : null}
      </div>
    </li>
  );
}

function CancelReturnDialog({
  orderId,
  record,
  onClose,
}: {
  orderId: string;
  record: OrderReturnDto;
  onClose: () => void;
}) {
  const mutation = useOrderMutation(orderId, (reason: string) =>
    apiSend<OrderReturnResultDto>("POST", `/orders/${orderId}/returns/${record.id}/cancel`, { reason }),
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={record.type === "RTO" ? "Cancel this return to origin?" : "Cancel this customer return?"}
      description="Use this when the items are not coming back after all. Stock does not change. The units can be included in a new return later."
      confirmLabel="Cancel return"
      pendingLabel="Cancelling…"
      cancelLabel="Keep return"
      destructive
      reason={{
        label: "Reason",
        placeholder: "e.g. Customer decided to keep the saree",
        required: true,
        minLength: 3,
        maxLength: 500,
      }}
      onConfirm={async ({ reason }) => {
        await mutation.mutateAsync(reason);
        toast.success("Return cancelled.");
      }}
    />
  );
}
