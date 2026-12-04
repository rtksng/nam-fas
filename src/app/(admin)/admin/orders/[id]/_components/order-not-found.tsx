"use client";

import { SearchX } from "lucide-react";
import Link from "next/link";

import { useSetBreadcrumbs } from "@/components/layouts/breadcrumbs-provider";
import { EmptyState } from "@/components/shared/empty-state";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";

const BREADCRUMBS = [{ label: "Orders", href: ROUTES.orders }, { label: "Order not found" }];

/** Friendly state for an order id that does not exist (or a link that is not a valid order link). */
export function OrderNotFound() {
  useSetBreadcrumbs(BREADCRUMBS);
  return (
    <div className="flex flex-1 items-start justify-center pt-6 md:pt-12">
      <EmptyState
        className="max-w-xl"
        icon={SearchX}
        titleAs="h1"
        title="Order not found"
        description="This order does not exist or the link is incomplete. Check the link, or find the order in the orders list."
        action={
          <Button asChild>
            <Link href={ROUTES.orders}>Go to all orders</Link>
          </Button>
        }
      />
    </div>
  );
}
