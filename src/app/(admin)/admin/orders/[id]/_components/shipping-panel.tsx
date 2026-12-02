"use client";

import {
  CalendarClock,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  History,
  PackageSearch,
  Pencil,
  Plus,
  RefreshCw,
  SearchCheck,
  Truck,
  X,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateText, DateTimeText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { KeyValueList } from "@/components/shared/key-value-list";
import { SHIPPING_PROVIDER_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { ShipmentEventSource } from "@/generated/prisma/enums";
import { apiSend, apiUrl, getErrorMessage } from "@/lib/http/client";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import { SHIPMENT_STATUS_LABELS } from "@/modules/shipping/shipping.rules";
import type { ApplyEventsResult } from "@/modules/shipping/shipping.types";

import { Callout } from "./callout";
import { CreateShipmentDialog } from "./create-shipment-dialog";
import { createShipmentBlockedReason, nextShipmentStatuses, plural, safeExternalUrl } from "./order-detail-rules";
import { SchedulePickupDialog } from "./schedule-pickup-dialog";
import { TrackingUpdateDialog } from "./tracking-update-dialog";
import { UpdateShipmentDialog } from "./update-shipment-dialog";
import {
  useOrderMutation,
  useOrderShipments,
  useShippingProviders,
  type ShipmentEventView,
  type ShipmentView,
} from "./use-order-data";

const EVENT_SOURCE_LABELS: Record<ShipmentEventSource, string> = {
  MANUAL: "Manual update",
  WEBHOOK: "Courier update",
  SYNC: "Tracking sync",
  SYSTEM: "System",
};

/** The order's shipment: details, tracking history and every shipping action. */
export function ShippingPanel({ order, className }: { order: OrderDetailDto; className?: string }) {
  const query = useOrderShipments(order.id);
  const [createOpen, setCreateOpen] = React.useState(false);
  const shipments = query.data ?? [];
  const active = shipments.find((shipment) => shipment.isActive) ?? null;
  const cancelled = shipments.filter((shipment) => !shipment.isActive);
  const blocked = createShipmentBlockedReason(
    order.status,
    order.activeShipment !== null || active !== null,
    order.phoneCheck !== null && order.phoneCheck.checkedAt === null,
  );
  const canCreate = blocked === null && query.isSuccess;

  return (
    <SectionCard id="shipping" title="Shipping" className={className}>
      {query.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label="Loading shipping">
          <Skeleton className="h-6 w-1/3" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : query.isError && !query.data ? (
        <ErrorState
          bordered={false}
          className="py-4"
          title="Shipping details could not be loaded"
          error={query.error}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {active ? (
            <ActiveShipment order={order} shipment={active} />
          ) : (
            <EmptyState
              bordered={false}
              className="py-6"
              icon={Truck}
              title="No shipment yet"
              description={noShipmentText(order, blocked)}
              action={
                canCreate ? (
                  <Button onClick={() => setCreateOpen(true)}>
                    <Plus aria-hidden="true" />
                    Create shipment
                  </Button>
                ) : null
              }
            />
          )}
          {cancelled.length > 0 ? <CancelledShipments shipments={cancelled} /> : null}
        </div>
      )}
      <CreateShipmentDialog order={order} open={createOpen} onOpenChange={setCreateOpen} />
    </SectionCard>
  );
}

function noShipmentText(order: OrderDetailDto, blocked: string | null): string {
  switch (order.status) {
    case "CONFIRMED":
    case "PACKED":
      return "Create a shipment to record the courier and AWB number and track the delivery. Handing the parcel over yourself? Use “More actions” at the top of the page.";
    case "SHIPPED":
      return "This order was marked as shipped without a courier shipment.";
    case "DELIVERED":
      return "This order was delivered without a courier shipment (handed over in person).";
    case "RETURNED":
      return "This order has been returned.";
    default:
      return blocked ?? "No shipment has been created for this order.";
  }
}

type ShipmentDialog = "track" | "update" | "pickup" | "cancel" | null;

function ActiveShipment({ order, shipment }: { order: OrderDetailDto; shipment: ShipmentView }) {
  const providers = useShippingProviders();
  const provider = providers.data?.find((candidate) => candidate.code === shipment.provider);
  const [dialog, setDialog] = React.useState<ShipmentDialog>(null);
  const openDialog = (next: Exclude<ShipmentDialog, null>) => setDialog(next);
  const { actions } = shipment;
  const canTrack = actions.canRecordEvent && nextShipmentStatuses(shipment.status).length > 0;
  const canPickup = actions.canSchedulePickup && provider?.capabilities.pickup === true;
  const isCod = shipment.paymentMode === "COD" && shipment.codAmount > 0;
  const returning =
    shipment.rtoInitiatedAt !== null || shipment.rtoDeliveredAt !== null || shipment.status.startsWith("RTO_");
  const finished = shipment.status === "DELIVERED" || shipment.status === "CANCELLED" || returning;
  const codLabel =
    shipment.status === "DELIVERED"
      ? "Collected on delivery"
      : returning
        ? "Cash on delivery (not collected)"
        : "Collect on delivery";
  const trackingUrl = safeExternalUrl(shipment.trackingUrl);

  const sync = useOrderMutation(order.id, () =>
    apiSend<{ result: ApplyEventsResult; shipment: ShipmentView }>("POST", `/shipping/shipments/${shipment.id}/sync`),
  );
  const reconcile = useOrderMutation(order.id, () =>
    apiSend<ShipmentView>("POST", `/shipping/shipments/${shipment.id}/reconcile`),
  );
  const cancel = useOrderMutation(order.id, (reason: string) =>
    apiSend<ShipmentView>("POST", `/shipping/shipments/${shipment.id}/cancel`, { reason }),
  );

  async function runSync() {
    try {
      const { result, shipment: updated } = await sync.mutateAsync(undefined);
      if (result.applied > 0) {
        toast.success(`Tracking updated: ${SHIPMENT_STATUS_LABELS[updated.status]}.`, {
          description: `${plural(result.applied, "new update")} from the courier.`,
        });
      } else {
        toast.info("Tracking is already up to date.");
      }
    } catch (error) {
      toast.error("Tracking could not be synced.", { description: getErrorMessage(error) });
    }
  }

  async function runReconcile() {
    try {
      const updated = await reconcile.mutateAsync(undefined);
      if (updated.status === "CANCELLED") {
        toast.warning("No booking was found at the courier.", {
          description: "The shipment was released — you can create a new one.",
          duration: 10_000,
        });
      } else {
        toast.success(updated.awbNumber ? `Booking confirmed with AWB ${updated.awbNumber}.` : "Booking confirmed.");
      }
    } catch (error) {
      toast.error("The booking could not be checked.", { description: getErrorMessage(error) });
    }
  }

  async function copyAwb() {
    if (!shipment.awbNumber) return;
    try {
      await navigator.clipboard.writeText(shipment.awbNumber);
      toast.success("AWB number copied.");
    } catch {
      toast.error("Could not copy. Select the number and copy it manually.");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Truck className="size-4" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="font-medium break-words">{shipment.courierName}</span>
            <span className="text-xs text-muted-foreground">
              {SHIPPING_PROVIDER_LABELS[shipment.provider]} · created <DateTimeText value={shipment.createdAt} />
            </span>
          </div>
        </div>
        <StatusBadge kind="shipment" status={shipment.status} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        {shipment.awbNumber ? (
          <>
            <span className="min-w-0 break-words">
              AWB <span className="font-medium tabular-nums">{shipment.awbNumber}</span>
            </span>
            <Button variant="ghost" size="icon-xs" onClick={copyAwb} aria-label="Copy AWB number">
              <Copy aria-hidden="true" />
            </Button>
          </>
        ) : (
          <span className="text-muted-foreground">
            No AWB number yet
            {actions.canEdit && shipment.provider === "MANUAL" ? " — add it with “Update details”." : "."}
          </span>
        )}
        {trackingUrl ? (
          <a
            href={trackingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
          >
            Track parcel
            <ExternalLink className="size-3.5" aria-hidden="true" />
            <span className="sr-only"> (opens the courier website in a new tab)</span>
          </a>
        ) : null}
      </div>

      {shipment.bookingUncertain ? (
        <Callout
          tone="warning"
          role="alert"
          title="The courier has not confirmed this booking"
          action={
            actions.canReconcile ? (
              <Button size="sm" variant="outline" onClick={runReconcile} disabled={reconcile.isPending}>
                {reconcile.isPending ? <Spinner aria-hidden="true" /> : <SearchCheck aria-hidden="true" />}
                {reconcile.isPending ? "Checking…" : "Resolve booking"}
              </Button>
            ) : null
          }
        >
          The booking request timed out, so we do not know yet whether the courier created it. Resolve the booking
          before creating another shipment or recording updates.
        </Callout>
      ) : null}
      {shipment.lastError ? (
        <Callout tone="danger" role="alert" title="Last problem reported">
          {shipment.lastError}
        </Callout>
      ) : null}

      <KeyValueList
        columns={2}
        items={[
          {
            key: "cod",
            label: isCod ? codLabel : "Collect on delivery",
            value: isCod ? <Money value={shipment.codAmount} className="font-medium" /> : "Nothing (prepaid)",
          },
          {
            key: "package",
            label: "Package",
            value: `${shipment.packageWeightGrams} g · ${shipment.packageLengthCm} × ${shipment.packageWidthCm} × ${shipment.packageHeightCm} cm`,
          },
          {
            key: "charged",
            label: "Shipping charged to customer",
            value: shipment.shippingChargeToCustomer > 0 ? <Money value={shipment.shippingChargeToCustomer} /> : "Free",
          },
          {
            key: "cost",
            label: "Courier cost",
            value: shipment.actualCourierCost !== null ? <Money value={shipment.actualCourierCost} /> : "Not recorded",
          },
          {
            key: "rto",
            label: "Return (RTO) charges",
            value: <Money value={shipment.rtoCharges} />,
            hidden: shipment.rtoCharges === null,
          },
          {
            key: "pickup",
            label: "Pickup",
            value: (
              <>
                <DateTimeText value={shipment.pickupScheduledFor} />
                {shipment.pickupReference ? ` · ref ${shipment.pickupReference}` : null}
              </>
            ),
            hidden: shipment.pickupScheduledFor === null,
          },
          {
            key: "shipped",
            label: "Handed over",
            value: <DateTimeText value={shipment.shippedAt} />,
            hidden: !shipment.shippedAt,
          },
          {
            key: "edd",
            label: "Estimated delivery",
            value: shipment.estimatedDeliveryDate ? (
              <DateText value={shipment.estimatedDeliveryDate} dateOnly />
            ) : (
              "Not set"
            ),
            hidden: finished,
          },
          {
            key: "delivered",
            label: "Delivered",
            value: <DateTimeText value={shipment.deliveredAt} />,
            hidden: !shipment.deliveredAt,
          },
          {
            key: "attempts",
            label: "Failed delivery attempts",
            value: `${shipment.deliveryAttempts}${shipment.lastFailureReason ? ` · last: ${shipment.lastFailureReason}` : ""}`,
            hidden: shipment.deliveryAttempts === 0,
          },
          {
            key: "rtoInfo",
            label: shipment.rtoDeliveredAt ? "Returned to you" : "Returning to you",
            value: (
              <>
                {shipment.rtoReason ?? "Return to origin"}
                {shipment.rtoDeliveredAt ? (
                  <>
                    {" "}
                    · received back <DateTimeText value={shipment.rtoDeliveredAt} />
                  </>
                ) : shipment.rtoInitiatedAt ? (
                  <>
                    {" "}
                    · since <DateTimeText value={shipment.rtoInitiatedAt} />
                  </>
                ) : null}
              </>
            ),
            hidden: !shipment.rtoInitiatedAt && !shipment.rtoDeliveredAt,
          },
          {
            key: "synced",
            label: "Last tracking sync",
            value: <DateTimeText value={shipment.lastSyncedAt} />,
            hidden: !shipment.lastSyncedAt,
          },
          {
            key: "notes",
            label: "Notes",
            value: <span className="whitespace-pre-wrap">{shipment.deliveryNotes}</span>,
            hidden: !shipment.deliveryNotes,
            fullWidth: true,
          },
        ]}
      />

      <div className="flex flex-wrap gap-2">
        {canTrack ? (
          <Button size="sm" onClick={() => openDialog("track")}>
            <History aria-hidden="true" />
            Add tracking update
          </Button>
        ) : null}
        {actions.canEdit ? (
          <Button size="sm" variant="outline" onClick={() => openDialog("update")}>
            <Pencil aria-hidden="true" />
            Update details
          </Button>
        ) : null}
        {actions.canDownloadLabel ? (
          <Button size="sm" variant="outline" asChild>
            <a href={apiUrl(`/shipping/shipments/${shipment.id}/label`)} target="_blank" rel="noopener noreferrer">
              <FileText aria-hidden="true" />
              Shipping label
              <span className="sr-only"> (PDF, opens in a new tab)</span>
            </a>
          </Button>
        ) : null}
        {actions.canSync ? (
          <Button size="sm" variant="outline" onClick={runSync} disabled={sync.isPending}>
            {sync.isPending ? <Spinner aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            {sync.isPending ? "Syncing…" : "Sync tracking"}
          </Button>
        ) : null}
        {actions.canReconcile && !shipment.bookingUncertain ? (
          <Button size="sm" variant="outline" onClick={runReconcile} disabled={reconcile.isPending}>
            {reconcile.isPending ? <Spinner aria-hidden="true" /> : <SearchCheck aria-hidden="true" />}
            {reconcile.isPending ? "Checking…" : "Resolve booking"}
          </Button>
        ) : null}
        {canPickup ? (
          <Button size="sm" variant="outline" onClick={() => openDialog("pickup")}>
            <CalendarClock aria-hidden="true" />
            Schedule pickup
          </Button>
        ) : null}
        {actions.canCancel ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => openDialog("cancel")}
          >
            <X aria-hidden="true" />
            Cancel shipment
          </Button>
        ) : null}
      </div>

      <ShipmentEvents events={shipment.events} />

      <TrackingUpdateDialog
        order={order}
        shipment={shipment}
        open={dialog === "track"}
        onOpenChange={(open) => setDialog(open ? "track" : null)}
      />
      <UpdateShipmentDialog
        orderId={order.id}
        shipment={shipment}
        open={dialog === "update"}
        onOpenChange={(open) => setDialog(open ? "update" : null)}
      />
      {canPickup ? (
        <SchedulePickupDialog
          orderId={order.id}
          shipment={shipment}
          open={dialog === "pickup"}
          onOpenChange={(open) => setDialog(open ? "pickup" : null)}
        />
      ) : null}
      {dialog === "cancel" ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          title="Cancel this shipment?"
          description={
            shipment.provider === "MANUAL"
              ? "Cancel the shipment if the parcel will not go with this courier. Remember to cancel the booking with the courier yourself."
              : `${shipment.courierName} will be asked to cancel the booking first.`
          }
          confirmLabel="Cancel shipment"
          pendingLabel="Cancelling…"
          cancelLabel="Keep shipment"
          destructive
          reason={{
            label: "Reason",
            placeholder: "e.g. Customer asked to delay delivery",
            required: true,
            minLength: 3,
            maxLength: 500,
          }}
          onConfirm={async ({ reason }) => {
            await cancel.mutateAsync(reason);
            toast.success("Shipment cancelled.", { description: "You can create a new shipment for this order." });
          }}
        >
          <p className="text-sm text-muted-foreground">
            Stock does not change — the order stays {order.status === "PACKED" ? "packed" : "confirmed"} and its stock
            stays reserved.
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function ShipmentEvents({ events }: { events: ShipmentEventView[] }) {
  if (events.length === 0) return null;
  return (
    <div className="flex flex-col gap-3 border-t pt-4">
      <h3 className="text-sm font-medium">Tracking history</h3>
      <ol className="flex flex-col" aria-label="Tracking history, newest first">
        {events.map((event, index) => {
          const isLast = index === events.length - 1;
          return (
            <li key={event.id} className="relative flex gap-3 pb-4 last:pb-0">
              {!isLast ? (
                <span aria-hidden="true" className="absolute top-4 bottom-0 left-[5px] w-px bg-border" />
              ) : null}
              <span
                aria-hidden="true"
                className={
                  index === 0
                    ? "relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-primary bg-primary"
                    : "relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-border bg-background"
                }
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-sm font-medium">{SHIPMENT_STATUS_LABELS[event.status]}</span>
                  <DateTimeText value={event.occurredAt} className="text-xs text-muted-foreground" />
                </div>
                {event.location || event.description ? (
                  <p className="text-sm break-words text-muted-foreground">
                    {[event.location, event.description].filter(Boolean).join(" · ")}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {EVENT_SOURCE_LABELS[event.source]}
                  {event.providerStatus ? ` · courier status “${event.providerStatus}”` : null}
                  {event.applied ? null : " · kept for history (did not change the status)"}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function CancelledShipments({ shipments }: { shipments: ShipmentView[] }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2 border-t pt-3">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="w-fit px-2 text-muted-foreground">
          <PackageSearch aria-hidden="true" />
          {plural(shipments.length, "cancelled shipment")}
          <ChevronDown
            className={open ? "rotate-180 transition-transform" : "transition-transform"}
            aria-hidden="true"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col gap-2">
          {shipments.map((shipment) => (
            <li
              key={shipment.id}
              className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-sm text-muted-foreground"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 font-medium break-words text-foreground">
                  {shipment.courierName}
                  {shipment.awbNumber ? ` · AWB ${shipment.awbNumber}` : null}
                </span>
                <StatusBadge kind="shipment" status={shipment.status} />
              </div>
              <span className="text-xs">
                Created <DateTimeText value={shipment.createdAt} />
                {shipment.cancelledAt ? (
                  <>
                    {" "}
                    · cancelled <DateTimeText value={shipment.cancelledAt} />
                  </>
                ) : null}
              </span>
              {shipment.cancellationReason ? (
                <span className="text-xs break-words">Reason: {shipment.cancellationReason}</span>
              ) : null}
              {shipment.lastError ? (
                <span className="text-xs break-words text-destructive">{shipment.lastError}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
