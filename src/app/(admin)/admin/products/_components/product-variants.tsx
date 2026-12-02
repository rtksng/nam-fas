"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ArchiveRestore, Layers, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ROUTES } from "@/config/constants";
import { apiSend, getErrorMessage } from "@/lib/http/client";
import type { ProductDetailDto, ProductVariantDto } from "@/modules/products/products.types";

import { productApiPath, refreshProductData } from "./catalog-api";
import { formatCount, joinParts } from "./catalog-utils";
import { VariantFormDialog, type VariantDialogState } from "./variant-form-dialog";

/** "Variants" tab: the product's colours/designs with their own SKU, price and stock. */
export function ProductVariants({ product }: { product: ProductDetailDto }) {
  const queryClient = useQueryClient();
  const readOnly = product.status === "ARCHIVED";
  const [dialog, setDialog] = React.useState<VariantDialogState>(null);
  const [archiveTarget, setArchiveTarget] = React.useState<ProductVariantDto | null>(null);
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [showArchived, setShowArchived] = React.useState(false);

  const named = product.variants.filter((variant) => !variant.isDefault);
  const current = named.filter((variant) => variant.status !== "ARCHIVED");
  const archived = named.filter((variant) => variant.status === "ARCHIVED");
  const rows = showArchived ? named : current;

  const restore = useMutation({
    mutationFn: (variant: ProductVariantDto) =>
      apiSend<ProductVariantDto>("PATCH", productApiPath(product.id, "variants", variant.id), { status: "ACTIVE" }),
    onSuccess: async (variant) => {
      await refreshProductData(queryClient, { productId: product.id });
      toast.success(`Variant ${variant.name} restored`, { description: "It is active again." });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  async function archive(variant: ProductVariantDto) {
    await apiSend<ProductVariantDto>("POST", productApiPath(product.id, "variants", variant.id, "archive"));
    await refreshProductData(queryClient, { productId: product.id });
    toast.success(`Variant ${variant.name} archived`, { description: "Its stock history is kept." });
  }

  const columns = React.useMemo<ColumnDef<ProductVariantDto>[]>(
    () => [
      {
        id: "name",
        header: "Variant",
        meta: { cellClassName: "min-w-40" },
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col">
            <span className="font-medium">{row.original.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{row.original.sku}</span>
          </div>
        ),
      },
      {
        id: "details",
        header: "Colour / design",
        cell: ({ row }) =>
          joinParts([row.original.color, row.original.pattern, row.original.design]) || (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: "price",
        header: "Customer pays",
        meta: { align: "right" },
        cell: ({ row }) => {
          const { pricing, sellingPrice } = row.original;
          return (
            <div className="flex flex-col items-end">
              <Money value={pricing.finalPrice} className="font-medium" />
              {pricing.mrp > pricing.finalPrice ? (
                <span className="text-xs text-muted-foreground">
                  <span className="sr-only">MRP </span>
                  <Money value={pricing.mrp} className="line-through" />
                </span>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {sellingPrice === null ? "Product price" : "Own price"}
              </span>
            </div>
          );
        },
      },
      {
        id: "cost",
        header: "Cost",
        meta: { align: "right" },
        cell: ({ row }) => (
          <div className="flex flex-col items-end">
            <Money value={row.original.pricing.costPrice} />
            <span className="text-xs text-muted-foreground">
              {row.original.costPrice === null ? "Product cost" : "Own cost"}
            </span>
          </div>
        ),
      },
      {
        id: "status",
        header: "Status",
        cell: ({ row }) => <StatusBadge kind="variant" status={row.original.status} />,
      },
      {
        id: "stock",
        header: "Stock",
        meta: { align: "right" },
        cell: ({ row }) => {
          const inventory = row.original.inventory;
          if (!inventory) return <span className="text-muted-foreground">—</span>;
          return (
            <div className="flex flex-col items-end gap-1">
              <span className="whitespace-nowrap tabular-nums">
                <span className="font-medium">{formatCount(inventory.available)}</span> available
              </span>
              <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                of {formatCount(inventory.physical)} in hand
              </span>
              {row.original.status !== "ARCHIVED" && inventory.stockLevel !== "in_stock" ? (
                <StatusBadge kind="stock" status={inventory.stockLevel} />
              ) : null}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const variant = row.original;
          if (readOnly) return null;
          if (variant.status === "ARCHIVED") {
            const restoring = restore.isPending && restore.variables?.id === variant.id;
            return (
              <Button variant="outline" size="sm" onClick={() => restore.mutate(variant)} disabled={restore.isPending}>
                {restoring ? <Spinner aria-hidden="true" /> : <ArchiveRestore aria-hidden="true" />}
                Restore
                <span className="sr-only">{variant.name}</span>
              </Button>
            );
          }
          return (
            <div className="flex items-center justify-end gap-1">
              <Button variant="outline" size="sm" onClick={() => setDialog({ mode: "edit", variant })}>
                <Pencil aria-hidden="true" />
                Edit
                <span className="sr-only">{variant.name}</span>
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link href={`${ROUTES.inventory}?search=${encodeURIComponent(variant.sku)}`}>
                  Stock
                  <span className="sr-only">of {variant.name}</span>
                </Link>
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => {
                  setArchiveTarget(variant);
                  setArchiveOpen(true);
                }}
              >
                <Archive aria-hidden="true" />
                <span className="sr-only">Archive {variant.name}</span>
              </Button>
            </div>
          );
        },
      },
    ],
    [readOnly, restore],
  );

  const addButton = readOnly ? null : (
    <Button onClick={() => setDialog({ mode: "create" })}>
      <Plus aria-hidden="true" />
      Add variant
    </Button>
  );

  return (
    <SectionCard
      title="Variants"
      description={
        product.hasVariants ? "Each variant has its own stock code, stock and, if you like, its own price." : undefined
      }
      actions={product.hasVariants ? addButton : null}
    >
      {!product.hasVariants ? (
        <EmptyState
          bordered={false}
          icon={Layers}
          title="This saree is sold as a single item"
          description={
            readOnly
              ? "It has no variants."
              : "Add variants if it comes in more than one colour or design. Each variant gets its own stock code and stock, and can have its own price."
          }
          action={addButton}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(variant) => variant.id}
            label="Variants"
            rowClassName={(variant) =>
              variant.status === "ARCHIVED" ? "bg-muted/30 text-muted-foreground" : undefined
            }
            emptyState={
              <EmptyState
                bordered={false}
                icon={Layers}
                title="No active variants"
                description="Every variant of this saree is archived. Show archived variants to restore one, or add a new one."
              />
            }
          />
          {archived.length > 0 ? (
            <Button
              variant="link"
              size="sm"
              className="w-fit px-0"
              onClick={() => setShowArchived((value) => !value)}
              aria-pressed={showArchived}
            >
              {showArchived ? "Hide archived variants" : `Show archived variants (${archived.length})`}
            </Button>
          ) : null}
        </div>
      )}

      <VariantFormDialog
        product={product}
        state={dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      />
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={`Archive variant ${archiveTarget?.name ?? ""}?`}
        description="It can no longer be added to orders. Its stock history is kept, and you can restore it later."
        confirmLabel="Archive variant"
        pendingLabel="Archiving…"
        destructive
        onConfirm={async () => {
          if (archiveTarget) await archive(archiveTarget);
        }}
      />
    </SectionCard>
  );
}
