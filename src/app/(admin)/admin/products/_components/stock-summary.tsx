import { ArrowUpRight } from "lucide-react";
import Link from "next/link";

import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import type { ProductDetailDto } from "@/modules/products/products.types";

import { formatCount, stockLevelFromVariants } from "./catalog-utils";

/** Stock totals of a product (all non-archived variants) with a link to manage stock in Inventory. */
export function StockSummary({ product }: { product: ProductDetailDto }) {
  const level = stockLevelFromVariants(product.variants);
  const items = [
    { label: "In hand", value: product.stock.physical, hint: "Pieces you have" },
    { label: "Reserved", value: product.stock.reserved, hint: "Kept for confirmed orders" },
    { label: "Available to sell", value: product.stock.available, hint: "In hand minus reserved" },
    { label: "Damaged", value: product.stock.damaged, hint: "Not sellable" },
  ];
  return (
    <SectionCard
      title="Stock"
      description={
        product.hasVariants ? "Totals across all variants. Each variant's stock is on the Variants tab." : undefined
      }
      actions={
        <Button asChild variant="outline" size="sm">
          <Link href={`${ROUTES.inventory}?search=${encodeURIComponent(product.sku)}`}>
            Manage stock
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </Button>
      }
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        {items.map((item) => (
          <div key={item.label} className="flex min-w-0 flex-col gap-1">
            <dt className="text-xs font-medium text-muted-foreground">{item.label}</dt>
            <dd className="text-2xl font-semibold tracking-tight tabular-nums">{formatCount(item.value)}</dd>
            <dd className="text-xs text-muted-foreground">{item.hint}</dd>
          </div>
        ))}
      </dl>
      {level !== "in_stock" ? (
        <p className="mt-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <StatusBadge kind="stock" status={level} />
          {level === "out_of_stock"
            ? "Nothing is available to sell. Add stock from Inventory."
            : "Stock is running low. Consider restocking soon."}
        </p>
      ) : null}
    </SectionCard>
  );
}
