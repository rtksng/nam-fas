"use client";

import { ArrowRight, Bot, UserRound } from "lucide-react";

import { DateTimeText } from "@/components/shared/date-time-text";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { useSessionAdmin } from "./use-order-data";

/** Order status changes, newest first: from → to, note, time and who made the change. */
export function StatusHistoryCard({ order, className }: { order: OrderDetailDto; className?: string }) {
  const session = useSessionAdmin();
  const adminName = (adminId: string) =>
    session.data && session.data.id === adminId ? session.data.name || "You" : "Admin";

  return (
    <SectionCard id="history" title="Status history" description="Newest first." className={className}>
      {order.statusHistory.length === 0 ? (
        <p className="text-sm text-muted-foreground">No status changes recorded yet.</p>
      ) : (
        <ol className="flex flex-col">
          {order.statusHistory.map((entry, index) => {
            const isLast = index === order.statusHistory.length - 1;
            return (
              <li key={entry.id} className="relative flex gap-3 pb-5 last:pb-0">
                {!isLast ? (
                  <span aria-hidden="true" className="absolute top-6 bottom-0 left-[11px] w-px bg-border" />
                ) : null}
                <span
                  aria-hidden="true"
                  className="relative mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border bg-background text-muted-foreground"
                >
                  {entry.adminId ? <UserRound className="size-3.5" /> : <Bot className="size-3.5" />}
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.fromStatus ? (
                      <>
                        <StatusBadge kind="order" status={entry.fromStatus} />
                        <ArrowRight className="size-3.5 text-muted-foreground" aria-label="to" />
                      </>
                    ) : null}
                    <StatusBadge kind="order" status={entry.toStatus} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <DateTimeText value={entry.createdAt} /> ·{" "}
                    {entry.adminId ? `by ${adminName(entry.adminId)}` : "Automatic (system)"}
                  </p>
                  {entry.note ? <p className="text-sm break-words whitespace-pre-wrap">{entry.note}</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </SectionCard>
  );
}
