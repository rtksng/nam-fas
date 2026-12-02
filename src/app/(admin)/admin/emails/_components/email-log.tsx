"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Eye, Inbox, RotateCw, SearchX } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DateTimeText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  EMAIL_TYPE_INFO,
  type EmailMessageDto,
  type EmailStatus,
  type EmailType,
} from "@/modules/notifications/notifications.types";

import { EmailPreviewDialog, useEmailPreview } from "./email-preview-dialog";
import { ResendEmailDialog } from "./email-send-dialogs";
import {
  canResendEmail,
  EMAIL_STATUS_OPTIONS,
  EMAIL_TYPE_OPTIONS,
  emailListRefetchInterval,
  emailStatusDetail,
} from "./email-ui";

const FILTER_KEYS = ["status", "type"] as const;

interface RowActions {
  onPreview: (email: EmailMessageDto) => void;
  onResend: (email: EmailMessageDto) => void;
  timeZone: string;
}

function buildColumns({ onPreview, onResend, timeZone }: RowActions): ColumnDef<EmailMessageDto>[] {
  return [
    {
      id: "createdAt",
      header: "When",
      cell: ({ row }) => (
        <div className="flex min-w-32 flex-col">
          <DateTimeText value={row.original.createdAt} className="whitespace-nowrap" />
          {row.original.manual ? <span className="text-xs text-muted-foreground">Sent by you</span> : null}
        </div>
      ),
    },
    {
      id: "email",
      header: "Email",
      cell: ({ row }) => (
        <div className="flex max-w-80 min-w-48 flex-col">
          <span className="font-medium">{EMAIL_TYPE_INFO[row.original.type].label}</span>
          {row.original.subject ? (
            <span className="truncate text-xs text-muted-foreground" title={row.original.subject}>
              {row.original.subject}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "to",
      header: "Customer",
      cell: ({ row }) => (
        <div className="flex max-w-64 min-w-40 flex-col">
          <span className="truncate" title={row.original.toEmail}>
            {row.original.toEmail}
          </span>
          {row.original.orderId && row.original.orderNumber ? (
            <Link
              href={`${ROUTES.orders}/${row.original.orderId}`}
              className="w-fit text-xs text-primary underline-offset-4 hover:underline"
            >
              {row.original.orderNumber}
            </Link>
          ) : null}
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => {
        const detail = emailStatusDetail(row.original, timeZone);
        return (
          <div className="flex max-w-72 min-w-28 flex-col items-start gap-1">
            <StatusBadge kind="email" status={row.original.status} />
            {detail ? (
              <span className="line-clamp-2 text-xs break-words whitespace-normal text-muted-foreground" title={detail}>
                {detail}
              </span>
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
        const label = EMAIL_TYPE_INFO[row.original.type].label;
        return (
          <div className="flex justify-end gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onPreview(row.original)}
              aria-label={`Preview the ${label} email to ${row.original.toEmail}`}
            >
              <Eye aria-hidden="true" />
              <span className="hidden sm:inline">Preview</span>
            </Button>
            {canResendEmail(row.original) ? (
              <Button
                type="button"
                size="sm"
                variant={row.original.status === "FAILED" ? "outline" : "ghost"}
                onClick={() => onResend(row.original)}
                aria-label={`Send the ${label} email to ${row.original.toEmail} again`}
              >
                <RotateCw aria-hidden="true" />
                <span className="hidden sm:inline">Send again</span>
              </Button>
            ) : null}
          </div>
        );
      },
    },
  ];
}

/** Every email sent (or waiting, or failed), newest first, with filters and actions. */
export function EmailLog() {
  const { timeZone } = useBusinessSettings();
  const list = useListParams({ filterKeys: FILTER_KEYS });
  const status = list.params.filters.status as EmailStatus | undefined;
  const type = list.params.filters.type as EmailType | undefined;
  const apiQuery = React.useMemo(
    () => ({
      page: list.params.page,
      pageSize: list.params.pageSize,
      status,
      type,
      search: list.params.search || undefined,
    }),
    [list.params.page, list.params.pageSize, status, type, list.params.search],
  );
  const emails = useQuery({
    queryKey: queryKeys.emails.list(apiQuery),
    queryFn: ({ signal }) => apiGetPage<EmailMessageDto>("/emails", apiQuery, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => emailListRefetchInterval(query.state.data?.data),
  });
  const preview = useEmailPreview();
  const showPreview = preview.show;
  const [resend, setResend] = React.useState<{ email: EmailMessageDto | null; open: boolean }>({
    email: null,
    open: false,
  });
  const columns = React.useMemo(
    () =>
      buildColumns({
        timeZone,
        onPreview: (email) => showPreview({ type: email.type, messageId: email.id }),
        onResend: (email) => setResend({ email, open: true }),
      }),
    [timeZone, showPreview],
  );

  const page = emails.data?.meta.page ?? list.params.page;
  const emptyState =
    page > 1 ? (
      <EmptyState
        bordered={false}
        icon={Inbox}
        title="This page is empty"
        description="There are fewer emails now than when this page was opened."
        action={
          <Button variant="outline" onClick={() => list.setPage(1)}>
            Go to first page
          </Button>
        }
      />
    ) : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No emails match"
        description="Try another order number, address, status or email type."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={Inbox}
        title="No emails yet"
        description="Emails appear here as you confirm, ship and deliver orders for customers with an email address."
      />
    );

  return (
    <div className="flex flex-col gap-3">
      <DataTableToolbar
        searchValue={list.params.search}
        onSearchChange={list.setSearch}
        searchPlaceholder="Order number or email address…"
        searchLabel="Search emails by order number or email address"
        filters={
          <>
            <DataTableFilterSelect
              label="Status"
              value={status}
              onChange={(value) => list.setFilter("status", value ?? null)}
              options={EMAIL_STATUS_OPTIONS}
              allLabel="Any status"
            />
            <DataTableFilterSelect
              label="Email"
              value={type}
              onChange={(value) => list.setFilter("type", value ?? null)}
              options={EMAIL_TYPE_OPTIONS}
              allLabel="All emails"
            />
          </>
        }
        onReset={list.hasActiveFilters ? list.reset : undefined}
      />
      <DataTable
        label="Customer emails"
        columns={columns}
        data={emails.data?.data}
        meta={emails.data?.meta}
        isLoading={emails.isPending}
        isFetching={emails.isFetching && emails.isPlaceholderData}
        isError={emails.isError}
        error={emails.error}
        onRetry={() => void emails.refetch()}
        emptyState={emptyState}
        onPageChange={list.setPage}
        onPageSizeChange={list.setPageSize}
        getRowId={(row) => row.id}
      />
      <EmailPreviewDialog target={preview.target} open={preview.open} onClose={preview.close} />
      <ResendEmailDialog
        email={resend.email}
        open={resend.open}
        onClose={() => setResend((current) => ({ ...current, open: false }))}
      />
    </div>
  );
}
