import { EyeOff } from "lucide-react";

import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBps } from "@/lib/money";
import type { OrderDetailDto, OrderItemDto } from "@/modules/orders/orders.types";

import { itemTitle, lineDiscounts, marginSummary, plural, totalUnits } from "./order-detail-rules";

/** Order lines with prices, discounts and return quantities, followed by the order totals. */
export function OrderItemsCard({ order, className }: { order: OrderDetailDto; className?: string }) {
  const units = totalUnits(order.items);
  return (
    <SectionCard
      id="items"
      title="Items"
      description={`${plural(order.items.length, "item")} · ${plural(units, "unit")}`}
      className={className}
      flush
    >
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4">Item</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead className="text-right">Unit price</TableHead>
              <TableHead className="text-right">Product discount</TableHead>
              <TableHead className="text-right">Order discount</TableHead>
              <TableHead className="pr-4 text-right">Line total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.items.map((item) => {
              const discounts = lineDiscounts(item);
              return (
                <TableRow key={item.id} className="hover:bg-transparent">
                  <TableCell className="max-w-72 pl-4 align-top whitespace-normal">
                    <ItemDescription item={item} gstApplicable={order.gstApplicable} />
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">{item.quantity}</TableCell>
                  <TableCell className="text-right align-top">
                    <Money value={item.unitPrice} />
                  </TableCell>
                  <TableCell className="text-right align-top">
                    {discounts.productDiscountTotal > 0 ? (
                      <div className="flex flex-col items-end">
                        <Money value={discounts.productDiscountTotal} negative />
                        {item.quantity > 1 ? (
                          <span className="text-xs text-muted-foreground">
                            <Money value={item.unitDiscount} /> each
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right align-top">
                    {discounts.orderDiscountShare > 0 ? (
                      <Money value={discounts.orderDiscountShare} negative />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-right align-top font-medium">
                    <Money value={item.lineTotal} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <ul className="flex flex-col divide-y border-y md:hidden">
        {order.items.map((item) => {
          const discounts = lineDiscounts(item);
          return (
            <li key={item.id} className="flex flex-col gap-1.5 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <ItemDescription item={item} gstApplicable={order.gstApplicable} />
                <Money value={item.lineTotal} className="font-medium" />
              </div>
              <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span>
                  {item.quantity} × <Money value={item.unitPrice} />
                </span>
                {discounts.productDiscountTotal > 0 ? (
                  <span>
                    Product discount <Money value={discounts.productDiscountTotal} negative />
                  </span>
                ) : null}
                {discounts.orderDiscountShare > 0 ? (
                  <span>
                    Order discount <Money value={discounts.orderDiscountShare} negative />
                  </span>
                ) : null}
              </p>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-col gap-3 px-4 pt-4">
        <OrderTotals order={order} />
        <InternalFigures order={order} />
      </div>
    </SectionCard>
  );
}

function ItemDescription({ item, gstApplicable }: { item: OrderItemDto; gstApplicable: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-medium break-words text-foreground">{itemTitle(item)}</span>
      <span className="text-xs text-muted-foreground">
        SKU {item.sku}
        {gstApplicable && item.taxRateBps > 0 ? ` · GST ${formatBps(item.taxRateBps)}` : null}
      </span>
      {item.returnedQuantity > 0 || item.pendingReturnQuantity > 0 ? (
        <span className="flex flex-wrap gap-1.5">
          {item.returnedQuantity > 0 ? (
            <Badge variant="outline" className="border-stone-200 bg-stone-100 text-stone-700">
              {item.returnedQuantity} returned
            </Badge>
          ) : null}
          {item.pendingReturnQuantity > 0 ? (
            <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800">
              {item.pendingReturnQuantity} return pending
            </Badge>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

function OrderTotals({ order }: { order: OrderDetailDto }) {
  const discountLabel =
    order.orderDiscountType === "PERCENTAGE"
      ? `Order discount (${formatBps(order.orderDiscountValue)})`
      : "Order discount";
  return (
    <dl className="ml-auto flex w-full max-w-sm flex-col gap-1.5 text-sm">
      <div className="flex justify-between gap-4">
        <dt className="text-muted-foreground">Items subtotal</dt>
        <dd>
          <Money value={order.itemsSubtotal} />
        </dd>
      </div>
      {order.orderDiscountAmount > 0 ? (
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">{discountLabel}</dt>
          <dd>
            <Money value={order.orderDiscountAmount} negative />
          </dd>
        </div>
      ) : null}
      <div className="flex justify-between gap-4">
        <dt className="text-muted-foreground">Shipping</dt>
        <dd>{order.shippingCharge > 0 ? <Money value={order.shippingCharge} /> : <span>Free</span>}</dd>
      </div>
      {order.codFee > 0 ? (
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Cash on delivery fee</dt>
          <dd>
            <Money value={order.codFee} />
          </dd>
        </div>
      ) : null}
      <div className="mt-1 flex justify-between gap-4 border-t pt-2 text-base font-semibold">
        <dt>Total</dt>
        <dd>
          <Money value={order.grandTotal} />
        </dd>
      </div>
      {order.gstApplicable && order.taxTotal > 0 ? (
        <p className="text-right text-xs text-muted-foreground">
          Includes GST of <Money value={order.taxTotal} />
        </p>
      ) : null}
    </dl>
  );
}

function InternalFigures({ order }: { order: OrderDetailDto }) {
  const { cost, margin, percent } = marginSummary(order);
  return (
    <p className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
      <EyeOff className="size-3.5" aria-hidden="true" />
      <span>Only you see this:</span>
      <span>
        cost of goods <Money value={cost} muted />
      </span>
      <span aria-hidden="true">·</span>
      <span>
        gross margin <Money value={margin} muted />
        {percent !== null ? ` (${percent}%)` : null}
      </span>
    </p>
  );
}
