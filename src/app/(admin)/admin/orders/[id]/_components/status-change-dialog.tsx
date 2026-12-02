"use client";

import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ROUTES } from "@/config/constants";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { ManualStatusTarget } from "@/modules/orders/orders.rules";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { ConsequenceList } from "./callout";
import {
  plural,
  statusActionCopy,
  statusChangePayload,
  stockShortagesFromError,
  type StockShortageLine,
} from "./order-detail-rules";
import { isKeyReused, KEY_REUSED_MESSAGE, useOrderMutation, useOrderPayments } from "./use-order-data";

export interface StatusChangeDialogProps {
  order: OrderDetailDto;
  target: ManualStatusTarget;
  onClose: () => void;
}

/**
 * Confirms a manual status change (confirm, pack, ship, deliver, cancel), explains its consequences and
 * posts it with an Idempotency-Key. A 409 INSUFFICIENT_STOCK lists the items that are short. Cancelling
 * first cancels an open payment link, so the customer cannot pay for a cancelled order.
 * Mount it only while open: each opening gets a fresh key.
 */
export function StatusChangeDialog({ order, target, onClose }: StatusChangeDialogProps) {
  const idempotency = useIdempotencyKey();
  const [shortages, setShortages] = React.useState<StockShortageLine[]>([]);
  // Describe the order as it was when the dialog opened: after the change succeeds the refreshed order
  // arrives before the dialog has closed, and its copy (e.g. "no stock has been reserved") would be wrong.
  const [opened] = React.useState(order);
  const copy = statusActionCopy(target, opened);
  const mutation = useOrderMutation(order.id, (body: ReturnType<typeof statusChangePayload>) =>
    apiSend<OrderDetailDto>("POST", `/orders/${order.id}/status`, body, { idempotencyKey: idempotency.key }),
  );
  const payments = useOrderPayments(order.id);
  const openLink = target === "CANCELLED" ? (payments.data?.paymentLinks.find((link) => link.isOpen) ?? null) : null;

  async function handleConfirm({ reason }: { reason: string }) {
    setShortages([]);
    // Refused when the customer has just paid it: then the order is not cancelled either.
    if (openLink) await apiSend("POST", `/payment-links/${openLink.id}/cancel`);
    try {
      await mutation.mutateAsync(statusChangePayload(target, reason));
    } catch (error) {
      const short = stockShortagesFromError(error);
      if (short.length > 0) {
        setShortages(short);
        throw new Error(
          `Not enough stock to confirm this order, so nothing was reserved: ${plural(short.length, "item is", "items are")} short.`,
        );
      }
      if (isKeyReused(error)) {
        idempotency.reset();
        throw new Error(KEY_REUSED_MESSAGE);
      }
      throw error;
    }
    toast.success(copy.success);
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={copy.title}
      description={copy.description}
      confirmLabel={copy.confirmLabel}
      pendingLabel={copy.pendingLabel}
      cancelLabel={copy.cancelLabel}
      destructive={copy.destructive}
      reason={
        copy.input.kind === "reason"
          ? {
              label: copy.input.label,
              placeholder: copy.input.placeholder,
              required: true,
              minLength: 3,
              maxLength: 500,
            }
          : { label: copy.input.label, placeholder: copy.input.placeholder, required: false, maxLength: 500 }
      }
      onConfirm={handleConfirm}
    >
      <ConsequenceList items={copy.consequences} />
      {openLink ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          The payment link for {formatINR(openLink.amount)} is cancelled first, so the customer can no longer pay with
          it.
        </p>
      ) : null}
      {shortages.length > 0 ? (
        <ShortageList shortages={shortages} canEditItems={opened.editability.items} orderId={order.id} />
      ) : null}
    </ConfirmDialog>
  );
}

function ShortageList({
  shortages,
  canEditItems,
  orderId,
}: {
  shortages: StockShortageLine[];
  canEditItems: boolean;
  orderId: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      <p className="font-medium">Items without enough available stock</p>
      <ul className="flex flex-col gap-1.5">
        {shortages.map((line) => (
          <li key={line.key} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0 break-words">
              {line.name}
              {line.sku && line.sku !== line.name ? <span className="text-amber-800"> · SKU {line.sku}</span> : null}
            </span>
            <span className="tabular-nums">
              needs {line.requested}, available {line.available}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-amber-900">
        Add stock in{" "}
        <Link href={ROUTES.inventory} className="font-medium underline underline-offset-4">
          Inventory
        </Link>
        {canEditItems ? (
          <>
            {" "}
            or{" "}
            <Link href={`/admin/orders/${orderId}/edit`} className="font-medium underline underline-offset-4">
              edit the order
            </Link>{" "}
            to change the quantities
          </>
        ) : null}
        , then try again.
      </p>
    </div>
  );
}
