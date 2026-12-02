"use client";

import { useQuery } from "@tanstack/react-query";
import { Eye, MailX, RotateCw } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { DateTimeText } from "@/components/shared/date-time-text";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/config/constants";
import { apiGetPage, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { EMAIL_TYPE_INFO, type EmailMessageDto } from "@/modules/notifications/notifications.types";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { EmailPreviewDialog, useEmailPreview } from "../../../emails/_components/email-preview-dialog";
import { ResendEmailDialog } from "../../../emails/_components/email-send-dialogs";
import { canResendEmail, emailListRefetchInterval, emailStatusDetail } from "../../../emails/_components/email-ui";

/** The emails this order's customer received (or is about to), with preview and "send again". */
export function CustomerEmailsCard({ order, className }: { order: OrderDetailDto; className?: string }) {
  const { timeZone } = useBusinessSettings();
  const query = React.useMemo(() => ({ orderId: order.id, page: 1, pageSize: 20 }), [order.id]);
  const emails = useQuery({
    queryKey: queryKeys.emails.list(query),
    queryFn: ({ signal }) => apiGetPage<EmailMessageDto>("/emails", query, { signal }),
    refetchInterval: (state) => emailListRefetchInterval(state.state.data?.data),
  });
  const preview = useEmailPreview();
  const [resend, setResend] = React.useState<{ email: EmailMessageDto | null; open: boolean }>({
    email: null,
    open: false,
  });
  const address = order.customer.email;
  const rows = emails.data?.data ?? [];

  return (
    <SectionCard
      id="customer-emails"
      title="Customer emails"
      description={address ? `Order updates go to ${address}.` : undefined}
      className={className}
      actions={
        rows.length > 0 ? (
          <Button variant="ghost" size="sm" asChild>
            <Link href={`${ROUTES.emails}?search=${encodeURIComponent(order.orderNumber)}`}>View all</Link>
          </Button>
        ) : null
      }
    >
      {emails.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading customer emails">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : emails.isError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
          <span>{getErrorMessage(emails.error, "The emails could not be loaded.")}</span>
          <Button size="sm" variant="outline" onClick={() => void emails.refetch()} disabled={emails.isFetching}>
            Try again
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex gap-2 text-sm text-muted-foreground">
          {address ? null : <MailX className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
          <p>
            {address
              ? "No emails yet. Updates are emailed as the order is confirmed, shipped and delivered."
              : "This order has no email address, so the customer gets no email updates. Add an email to the customer before creating their next order."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y" aria-label="Emails for this order">
          {rows.map((email) => {
            const label = EMAIL_TYPE_INFO[email.type].label;
            const detail = emailStatusDetail(email, timeZone);
            return (
              <li key={email.id} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{label}</span>
                  <StatusBadge kind="email" status={email.status} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 break-words">
                    <DateTimeText value={email.sentAt ?? email.createdAt} />
                    {email.toEmail !== address ? ` · to ${email.toEmail}` : ""}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      onClick={() => preview.show({ type: email.type, messageId: email.id })}
                      aria-label={`Preview the ${label} email`}
                    >
                      <Eye aria-hidden="true" />
                    </Button>
                    {canResendEmail(email) ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        onClick={() => setResend({ email, open: true })}
                        aria-label={`Send the ${label} email again`}
                      >
                        <RotateCw aria-hidden="true" />
                      </Button>
                    ) : null}
                  </span>
                </div>
                {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
      <EmailPreviewDialog target={preview.target} open={preview.open} onClose={preview.close} />
      <ResendEmailDialog
        email={resend.email}
        open={resend.open}
        onClose={() => setResend((current) => ({ ...current, open: false }))}
      />
    </SectionCard>
  );
}
