"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Banknote, CircleCheck, Hourglass, Inbox, Info, Scissors, Truck } from "lucide-react";
import Link from "next/link";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import * as React from "react";

import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { labelFor, SHIPPING_PROVIDER_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { StatCard } from "@/components/shared/stat-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { CodSettlementDto, CodSettlementListMeta } from "@/modules/payments/payments.types";

import {
  COD_FILTER_LABELS,
  COD_FILTERS,
  codFilterFromParam,
  codStatusQuery,
  codTotalsHeading,
  codTotalsNote,
  DEFAULT_COD_FILTER,
  type CodFilter,
} from "./cod-settlement-model";
import { RecordRemittanceDialog } from "./record-remittance-dialog";

const FILTER_KEYS = ["status"] as const;

function buildColumns(onRecord: (settlement: CodSettlementDto) => void): ColumnDef<CodSettlementDto>[] {
  return [
    {
      id: "order",
      header: "Order",
      cell: ({ row }) => (
        <Link
          href={`${ROUTES.orders}/${row.original.orderId}`}
          className="font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline"
        >
          {row.original.orderNumber}
        </Link>
      ),
    },
    {
      id: "courier",
      header: "Courier",
      cell: ({ row }) => {
        const { courierName, provider, awbNumber } = row.original;
        return (
          <div className="flex max-w-48 min-w-32 flex-col">
            <span className="break-words">{courierName || labelFor(SHIPPING_PROVIDER_LABELS, provider)}</span>
            <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">
              {awbNumber ? `AWB ${awbNumber}` : "No AWB"}
            </span>
          </div>
        );
      },
    },
    {
      id: "collectedAt",
      header: "Collected on",
      cell: ({ row }) => <DateText value={row.original.collectedAt} />,
    },
    {
      id: "collected",
      header: "Collected",
      meta: { align: "right" },
      cell: ({ row }) => <Money value={row.original.collectedAmount} />,
    },
    {
      id: "settled",
      header: "Paid to you",
      meta: { align: "right" },
      cell: ({ row }) => {
        const { settledAmount, settledAt, settlementReference } = row.original;
        return (
          <div className="flex flex-col items-end">
            <Money value={settledAmount} muted={settledAmount === 0} />
            {settledAt && settledAmount > 0 ? (
              <span className="max-w-40 text-right text-xs wrap-anywhere text-muted-foreground">
                <DateText value={settledAt} />
                {settlementReference ? ` · ${settlementReference}` : ""}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "deductions",
      header: "Deductions",
      meta: { align: "right" },
      cell: ({ row }) => <Money value={row.original.deductionAmount} muted={row.original.deductionAmount === 0} />,
    },
    {
      id: "pending",
      header: "Pending",
      meta: { align: "right" },
      cell: ({ row }) => (
        <Money
          value={row.original.pendingAmount}
          className={cn(row.original.pendingAmount > 0 ? "font-medium text-amber-700" : "text-muted-foreground")}
        />
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => <StatusBadge kind="codSettlement" status={row.original.status} />,
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { align: "right" },
      cell: ({ row }) => (
        <Button
          type="button"
          size="sm"
          variant={row.original.status === "SETTLED" ? "ghost" : "outline"}
          onClick={() => onRecord(row.original)}
          aria-label={`${row.original.status === "SETTLED" ? "Edit remittance" : "Record remittance"} for ${row.original.orderNumber}`}
        >
          {row.original.status === "SETTLED" ? "Edit" : "Record remittance"}
        </Button>
      ),
    },
  ];
}

/** /admin/orders/cod-settlements — cash collected by couriers on delivery until it is paid to the shop. */
export function CodSettlementsPage() {
  const list = useListParams({ filterKeys: FILTER_KEYS });
  const filter = codFilterFromParam(list.params.filters.status);
  const apiQuery = React.useMemo(
    () => ({ page: list.params.page, pageSize: list.params.pageSize, status: codStatusQuery(filter) }),
    [list.params.page, list.params.pageSize, filter],
  );
  const settlements = useQuery({
    queryKey: queryKeys.payments.codSettlements(apiQuery),
    queryFn: ({ signal }) => apiGetPage<CodSettlementDto>("/payments/cod-settlements", apiQuery, { signal }),
    placeholderData: keepPreviousData,
  });
  const [selected, setSelected] = React.useState<CodSettlementDto | null>(null);
  const columns = React.useMemo(() => buildColumns(setSelected), []);

  const meta = settlements.data?.meta as CodSettlementListMeta | undefined;
  const totals = meta?.totals;
  const loadingTotals = settlements.isPending || (settlements.isPlaceholderData && settlements.isFetching);
  const totalsNote = codTotalsNote(filter);
  const setFilter = (next: CodFilter) => list.setFilter("status", next === DEFAULT_COD_FILTER ? null : next);
  // Failed load: show a dash rather than ₹0 (the table below explains the error and offers a retry).
  const amount = (value: number | undefined, className?: string) =>
    value === undefined ? (
      <span className="text-muted-foreground">—</span>
    ) : (
      <Money value={value} className={className} />
    );

  return (
    <>
      <PageHeader
        title="COD settlements"
        description="Cash collected by couriers on delivery, and how much of it has reached you."
        breadcrumbs={[{ label: "Orders", href: ROUTES.orders }, { label: "COD settlements" }]}
        back={{ href: ROUTES.orders, label: "Orders" }}
      />

      <div className="flex gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950">
        <Info className="mt-0.5 size-4 shrink-0 text-sky-700" aria-hidden="true" />
        <div className="flex flex-col gap-1">
          <p className="font-medium">A delivered COD order is not money in your bank yet</p>
          <p>
            When a courier delivers a cash-on-delivery parcel, they collect the money from the customer and pay it to
            you later, usually in a weekly remittance after keeping their COD charges. When a remittance arrives, record
            it here so you always know how much the couriers still owe you.
          </p>
        </div>
      </div>

      {/* The filter decides both the totals and the table, so it sits above both. */}
      <StatusFilter value={filter} onChange={setFilter} />

      <section aria-labelledby="cod-totals-heading" className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="cod-totals-heading" className="text-sm font-medium text-foreground">
            {codTotalsHeading(filter, totals?.count)}
          </h2>
          {totalsNote ? (
            <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              {totalsNote}
              <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={() => setFilter("ALL")}>
                Show all parcels
              </Button>
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            title="Collected by couriers"
            icon={Truck}
            value={amount(totals?.collected)}
            description="Cash taken from customers on delivery"
            tooltip="Cash the couriers collected from customers on delivery, for the parcels counted here."
            isLoading={loadingTotals}
          />
          <StatCard
            title="Paid to you"
            icon={Banknote}
            value={amount(totals?.settled)}
            description="Already transferred by the couriers"
            tooltip="Remittances you have recorded for the parcels counted here."
            isLoading={loadingTotals}
          />
          <StatCard
            title="Kept by couriers"
            icon={Scissors}
            value={amount(totals?.deductions)}
            description="COD charges and other deductions"
            tooltip="Amounts the couriers deducted instead of paying you."
            isLoading={loadingTotals}
          />
          <StatCard
            title="Still to be paid to you"
            icon={Hourglass}
            value={amount(totals?.pending, cn((totals?.pending ?? 0) > 0 && "text-amber-700"))}
            description="Collected but not yet remitted"
            tooltip="Collected − paid to you − kept by couriers."
            isLoading={loadingTotals}
          />
        </div>
      </section>

      <div className="flex flex-col gap-3">
        <DataTable
          label="COD settlements"
          columns={columns}
          data={settlements.data?.data}
          meta={meta}
          isLoading={settlements.isPending}
          isFetching={settlements.isFetching}
          isError={settlements.isError}
          error={settlements.error}
          onRetry={() => void settlements.refetch()}
          emptyState={<CodEmptyState filter={filter} page={meta?.page ?? 1} onFirstPage={() => list.setPage(1)} />}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          getRowId={(row) => row.id}
        />
      </div>

      <RecordRemittanceDialog settlement={selected} onClose={() => setSelected(null)} />
    </>
  );
}

function StatusFilter({ value, onChange }: { value: CodFilter; onChange: (value: CodFilter) => void }) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
      <span id="cod-status-filter-label" className="text-sm font-medium text-muted-foreground">
        Show
      </span>
      <RadioGroupPrimitive.Root
        value={value}
        onValueChange={(next) => onChange(codFilterFromParam(next))}
        aria-labelledby="cod-status-filter-label"
        className="flex flex-wrap gap-2"
      >
        {COD_FILTERS.map((option) => (
          <RadioGroupPrimitive.Item
            key={option}
            value={option}
            className={cn(
              "inline-flex h-8 items-center rounded-full border border-input bg-background px-3 text-sm transition-colors outline-none hover:bg-muted",
              "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
              "data-[state=checked]:border-primary data-[state=checked]:bg-primary/10 data-[state=checked]:font-medium",
            )}
          >
            {COD_FILTER_LABELS[option]}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </div>
  );
}

function CodEmptyState({ filter, page, onFirstPage }: { filter: CodFilter; page: number; onFirstPage: () => void }) {
  if (page > 1) {
    return (
      <EmptyState
        bordered={false}
        icon={Inbox}
        title="This page is empty"
        description="There are fewer settlements now than when this page was opened."
        action={
          <Button variant="outline" onClick={onFirstPage}>
            Go to first page
          </Button>
        }
      />
    );
  }
  if (filter === "UNSETTLED" || filter === "PENDING" || filter === "PARTIALLY_SETTLED") {
    return (
      <EmptyState
        bordered={false}
        icon={CircleCheck}
        title="Nothing waiting from the couriers"
        description="Every COD amount the couriers collected in this view has been paid to you."
      />
    );
  }
  return (
    <EmptyState
      bordered={false}
      icon={Inbox}
      title={filter === "SETTLED" ? "No settled COD payments yet" : "No COD collections yet"}
      description="When a cash-on-delivery order is delivered, the amount the courier collected appears here."
    />
  );
}
