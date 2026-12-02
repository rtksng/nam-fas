"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DateText } from "@/components/shared/date-time-text";
import { ROUTES } from "@/config/constants";
import type { InventoryMovementDto } from "@/modules/inventory/inventory.types";

import { BucketChangeText } from "./bucket-change";
import { inventoryItemName, pluralUnits } from "./inventory-format";
import { MovementTypeBadge } from "./movement-type-badge";

/** Narrower cell padding so the ledger fits a laptop screen. */
const TIGHT = { cellClassName: "px-3", headerClassName: "px-3" };

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function formatTime(value: string, timeZone: string): string {
  let formatter = timeFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-IN", { timeZone, timeStyle: "short" });
    timeFormatters.set(timeZone, formatter);
  }
  return formatter.format(new Date(value));
}

/** Date, time (business time zone) and who recorded the movement. */
function MovementWhen({ movement }: { movement: InventoryMovementDto }) {
  const { timeZone } = useBusinessSettings();
  const isAdmin = movement.actor === "admin";
  return (
    <div className="flex flex-col gap-0.5 whitespace-nowrap">
      <DateText value={movement.createdAt} className="text-foreground" />
      <span className="text-xs text-muted-foreground tabular-nums">
        {formatTime(movement.createdAt, timeZone)} ·{" "}
        <span title={isAdmin ? "Recorded by an admin" : "Recorded automatically, for example by a courier update"}>
          {isAdmin ? "Admin" : "System"}
        </span>
      </span>
    </div>
  );
}

/**
 * Columns of the movement ledger: when / by, item (optional), type and units, on hand, reserved and
 * damaged before → after, reason and order. `showItem: false` for a single item's history.
 */
export function movementColumns({ showItem = true }: { showItem?: boolean } = {}): ColumnDef<InventoryMovementDto>[] {
  const columns: (ColumnDef<InventoryMovementDto> | null)[] = [
    {
      id: "createdAt",
      header: "When",
      meta: { srLabel: "(date, time and who recorded it)" },
      cell: ({ row }) => <MovementWhen movement={row.original} />,
    },
    showItem
      ? {
          id: "item",
          header: "Item",
          meta: TIGHT,
          cell: ({ row }) => {
            const name = inventoryItemName(row.original);
            return (
              <div className="flex min-w-40 flex-col gap-0.5">
                <span className="max-w-52 truncate font-medium text-foreground" title={name}>
                  {name}
                </span>
                <span className="font-mono text-xs text-muted-foreground">{row.original.sku}</span>
              </div>
            );
          },
        }
      : null,
    {
      id: "type",
      header: "Type",
      meta: { srLabel: "and units", ...TIGHT },
      cell: ({ row }) => (
        <div className="flex flex-col items-start gap-1">
          <MovementTypeBadge type={row.original.type} />
          <span className="text-xs text-muted-foreground tabular-nums">{pluralUnits(row.original.quantity)}</span>
        </div>
      ),
    },
    {
      id: "stock",
      header: "On hand",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => (
        <BucketChangeText label="On hand" before={row.original.stockBefore} after={row.original.stockAfter} />
      ),
    },
    {
      id: "reserved",
      header: "Reserved",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => (
        <BucketChangeText label="Reserved" before={row.original.reservedBefore} after={row.original.reservedAfter} />
      ),
    },
    {
      id: "damaged",
      header: "Damaged",
      meta: { align: "right", ...TIGHT },
      cell: ({ row }) => (
        <BucketChangeText label="Damaged" before={row.original.damagedBefore} after={row.original.damagedAfter} />
      ),
    },
    {
      id: "reason",
      header: "Reason",
      meta: TIGHT,
      cell: ({ row }) =>
        row.original.reason ? (
          <span className="line-clamp-2 max-w-48 min-w-36 whitespace-normal" title={row.original.reason}>
            {row.original.reason}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: "order",
      header: "Order",
      meta: TIGHT,
      cell: ({ row }) => {
        const { orderId, orderNumber } = row.original;
        if (!orderId) return <span className="text-muted-foreground">—</span>;
        return (
          <Link
            href={`${ROUTES.orders}/${orderId}`}
            className="font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {orderNumber ?? "View order"}
          </Link>
        );
      },
    },
  ];
  return columns.filter((column): column is ColumnDef<InventoryMovementDto> => column !== null);
}
