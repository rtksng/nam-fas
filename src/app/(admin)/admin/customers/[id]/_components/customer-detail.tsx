"use client";

import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CircleCheck, IndianRupee, Pencil, Plus, ShoppingBag, UserX } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { DateText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { KeyValueList } from "@/components/shared/key-value-list";
import { Money } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { CardSkeleton, PageHeaderSkeleton, TableSkeleton } from "@/components/shared/skeletons";
import { StatCard } from "@/components/shared/stat-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/config/constants";
import { apiGet, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { formatPhone } from "@/lib/validation/phone";
import type { CustomerDetailDto } from "@/modules/customers/customers.types";

import { CustomerAddresses } from "./customer-addresses";
import { CustomerEditDialog } from "./customer-edit-dialog";
import { CustomerOrders } from "./customer-orders";

const count = new Intl.NumberFormat("en-IN");

/** Customer page: profile, order stats, address book and order history. */
export function CustomerDetail({ customerId }: { customerId: string }) {
  const [editOpen, setEditOpen] = React.useState(false);
  const customer = useQuery({
    queryKey: queryKeys.customers.detail(customerId),
    queryFn: ({ signal }) =>
      apiGet<CustomerDetailDto>(`/customers/${encodeURIComponent(customerId)}`, undefined, { signal }),
  });
  const createOrderHref = `${ROUTES.orderNew}?customerId=${encodeURIComponent(customerId)}`;

  if (customer.isPending) return <CustomerDetailSkeleton />;

  if (!customer.data) {
    const notFound = isApiError(customer.error) && customer.error.status === 404;
    return (
      <>
        <PageHeader
          title={notFound ? "Customer not found" : "Customer"}
          back={{ href: ROUTES.customers, label: "All customers" }}
          breadcrumbs={[{ label: "Customers", href: ROUTES.customers }, { label: "Details" }]}
        />
        {notFound ? (
          <EmptyState
            icon={UserX}
            title="We couldn't find this customer"
            description="The link may be wrong, or the customer may no longer exist."
            action={
              <Button asChild>
                <Link href={ROUTES.customers}>Back to customers</Link>
              </Button>
            }
          />
        ) : (
          <ErrorState
            title="Couldn't load this customer"
            error={customer.error}
            onRetry={() => void customer.refetch()}
            retrying={customer.isFetching}
          />
        )}
      </>
    );
  }

  const data = customer.data;
  return (
    <>
      <PageHeader
        title={data.name}
        description={
          <>
            Customer since <DateText value={data.createdAt} />
            {data.accountDeletedAt ? (
              <>
                {" · "}Deleted their website account on <DateText value={data.accountDeletedAt} />: their details and
                your notes were removed; orders keep their own copy.
              </>
            ) : null}
          </>
        }
        back={{ href: ROUTES.customers, label: "All customers" }}
        breadcrumbs={[{ label: "Customers", href: ROUTES.customers }, { label: data.name }]}
        actions={
          <>
            <Button variant="outline" onClick={() => setEditOpen(true)}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
            <Button asChild>
              <Link href={createOrderHref}>
                <Plus aria-hidden="true" />
                Create order
              </Link>
            </Button>
          </>
        }
      />

      <section aria-label="Order summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          title="Orders"
          icon={ShoppingBag}
          value={count.format(data.stats.orderCount)}
          description="all orders, any status"
        />
        <StatCard
          title="Delivered"
          icon={CircleCheck}
          value={count.format(data.stats.deliveredCount)}
          description="orders delivered"
        />
        <StatCard
          title="Total spent"
          icon={IndianRupee}
          value={<Money value={data.stats.totalSpent} />}
          description="paid, minus refunds"
          tooltip="Money received from this customer across all orders, minus refunds. Unpaid and cash-on-delivery amounts not yet collected are not included."
        />
        <StatCard
          title="Last order"
          icon={CalendarClock}
          value={data.stats.lastOrderAt ? <DateText value={data.stats.lastOrderAt} /> : "—"}
          description={data.stats.lastOrderAt ? "most recent order" : "no orders yet"}
        />
      </section>

      <div className="grid gap-6 *:min-w-0 lg:grid-cols-3 lg:items-start">
        <div className="flex min-w-0 flex-col gap-6 lg:order-last">
          <SectionCard
            title="Contact details"
            actions={
              <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)} aria-label="Edit contact details">
                <Pencil aria-hidden="true" />
                Edit
              </Button>
            }
          >
            <KeyValueList
              columns={1}
              items={[
                {
                  key: "phone",
                  label: "Phone",
                  value: (
                    <a
                      href={`tel:${data.phone}`}
                      className="tabular-nums underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      {formatPhone(data.phone)}
                    </a>
                  ),
                },
                {
                  key: "email",
                  label: "Email",
                  value: data.email ? (
                    <a
                      href={`mailto:${data.email}`}
                      className="break-all underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      {data.email}
                    </a>
                  ) : null,
                },
                {
                  key: "notes",
                  label: "Notes",
                  value: data.notes ? <span className="whitespace-pre-wrap">{data.notes}</span> : null,
                },
              ]}
            />
          </SectionCard>
          <CustomerAddresses customer={data} />
        </div>
        <div className="min-w-0 lg:col-span-2">
          <CustomerOrders customerId={data.id} createOrderHref={createOrderHref} />
        </div>
      </div>

      <CustomerEditDialog customer={data} open={editOpen} onOpenChange={setEditOpen} />
    </>
  );
}

function CustomerDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <PageHeaderSkeleton />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-28 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-6 *:min-w-0 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:order-last">
          <CardSkeleton lines={4} />
          <CardSkeleton lines={3} />
        </div>
        <div className="lg:col-span-2">
          <TableSkeleton rows={5} columns={5} />
        </div>
      </div>
    </div>
  );
}
