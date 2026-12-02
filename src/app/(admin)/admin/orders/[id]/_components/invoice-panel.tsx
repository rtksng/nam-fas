"use client";

import { Download, ExternalLink, FileText, Receipt } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateText, DateTimeText } from "@/components/shared/date-time-text";
import { ErrorState } from "@/components/shared/error-state";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { apiSend, apiUrl } from "@/lib/http/client";
import { canIssueInvoice, invoiceBlockedReason } from "@/modules/invoices/invoices.rules";
import type { InvoiceDto, InvoiceSummaryDto } from "@/modules/invoices/invoices.types";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { ConsequenceList } from "./callout";
import { isKeyReused, KEY_REUSED_MESSAGE, useOrderInvoices, useOrderMutation } from "./use-order-data";

/** The order's invoice: issue, view/download the PDF, cancel; cancelled invoices are listed below. */
export function InvoicePanel({ order, className }: { order: OrderDetailDto; className?: string }) {
  const query = useOrderInvoices(order.id);
  const [issueOpen, setIssueOpen] = React.useState(false);
  const [cancelTarget, setCancelTarget] = React.useState<InvoiceSummaryDto | null>(null);
  const invoices = query.data ?? [];
  const issued = invoices.find((invoice) => invoice.status === "ISSUED") ?? null;
  const cancelled = invoices.filter((invoice) => invoice.status === "CANCELLED");
  const blockedReason = invoiceBlockedReason(order.status, order.orderNumber);
  const canIssue = !issued && canIssueInvoice(order.status) && query.isSuccess;

  return (
    <SectionCard id="invoice" title="Invoice" className={className}>
      {query.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading invoices">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : query.isError && !query.data ? (
        <ErrorState
          bordered={false}
          className="py-4"
          title="Invoices could not be loaded"
          error={query.error}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {issued ? (
            <IssuedInvoice invoice={issued} onCancel={() => setCancelTarget(issued)} />
          ) : canIssue ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                No invoice yet. Issue one when you want to send or print it — it is created from the order as it is now.
              </p>
              <Button className="w-fit" onClick={() => setIssueOpen(true)}>
                <Receipt aria-hidden="true" />
                Issue invoice
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{blockedReason ?? "An invoice cannot be issued right now."}</p>
          )}
          {cancelled.length > 0 ? <CancelledInvoices invoices={cancelled} /> : null}
        </div>
      )}
      {issueOpen ? <IssueInvoiceDialog order={order} onClose={() => setIssueOpen(false)} /> : null}
      {cancelTarget ? (
        <CancelInvoiceDialog order={order} invoice={cancelTarget} onClose={() => setCancelTarget(null)} />
      ) : null}
    </SectionCard>
  );
}

function IssuedInvoice({ invoice, onCancel }: { invoice: InvoiceSummaryDto; onCancel: () => void }) {
  const pdfUrl = apiUrl(`/invoices/${invoice.id}/pdf`);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium tabular-nums">{invoice.invoiceNumber}</span>
          <span className="text-xs text-muted-foreground">
            Issued <DateText value={invoice.issuedAt} /> ·{" "}
            {invoice.gstApplicable ? "Tax invoice (GST)" : "Invoice without GST"}
          </span>
        </div>
        <StatusBadge kind="invoice" status={invoice.status} />
      </div>
      <dl className="flex justify-between gap-3 text-sm">
        <dt className="text-muted-foreground">Invoice total</dt>
        <dd className="font-medium">
          <Money value={invoice.grandTotal} />
        </dd>
      </dl>
      {invoice.gstApplicable && invoice.taxTotal > 0 ? (
        <p className="-mt-2 text-right text-xs text-muted-foreground">
          Includes GST of <Money value={invoice.taxTotal} />
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" asChild>
          <a href={pdfUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" />
            View PDF
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </Button>
        <Button size="sm" variant="outline" asChild>
          <a href={apiUrl(`/invoices/${invoice.id}/pdf`, { download: 1 })} download>
            <Download aria-hidden="true" />
            Download
          </a>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onCancel}
        >
          Cancel invoice
        </Button>
      </div>
    </div>
  );
}

function CancelledInvoices({ invoices }: { invoices: InvoiceSummaryDto[] }) {
  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <h3 className="text-xs font-medium text-muted-foreground">Cancelled invoices</h3>
      <ul className="flex flex-col gap-2">
        {invoices.map((invoice) => (
          <li
            key={invoice.id}
            className="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-xs text-muted-foreground"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground tabular-nums line-through decoration-muted-foreground/60">
                {invoice.invoiceNumber}
              </span>
              <a
                href={apiUrl(`/invoices/${invoice.id}/pdf`)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
              >
                <FileText className="size-3.5" aria-hidden="true" />
                View
                <span className="sr-only"> cancelled invoice {invoice.invoiceNumber} (opens in a new tab)</span>
              </a>
            </div>
            <span>
              Issued <DateText value={invoice.issuedAt} />
              {invoice.cancelledAt ? (
                <>
                  {" "}
                  · cancelled <DateTimeText value={invoice.cancelledAt} />
                </>
              ) : null}
            </span>
            {invoice.cancellationReason ? (
              <span className="break-words">Reason: {invoice.cancellationReason}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function IssueInvoiceDialog({ order, onClose }: { order: OrderDetailDto; onClose: () => void }) {
  const idempotency = useIdempotencyKey();
  const mutation = useOrderMutation(order.id, () =>
    apiSend<InvoiceDto>("POST", "/invoices", { orderId: order.id }, { idempotencyKey: idempotency.key }),
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Issue an invoice for ${order.orderNumber}?`}
      description="The invoice is a permanent snapshot of the order as it is now."
      confirmLabel="Issue invoice"
      pendingLabel="Issuing…"
      onConfirm={async () => {
        try {
          const invoice = await mutation.mutateAsync(undefined);
          toast.success(`Invoice ${invoice.invoiceNumber} issued.`);
        } catch (error) {
          if (isKeyReused(error)) {
            idempotency.reset();
            throw new Error(KEY_REUSED_MESSAGE);
          }
          throw error;
        }
      }}
    >
      <ConsequenceList
        items={[
          "The next invoice number is used up — numbers are never reused, even if the invoice is cancelled later.",
          "Later changes to the order (for example a new address) do not change an issued invoice. Cancel it and issue a new one if needed.",
          order.gstApplicable
            ? "GST is shown as included in the prices (tax invoice)."
            : "GST is not shown, because GST did not apply when the order was placed.",
        ]}
      />
    </ConfirmDialog>
  );
}

export function CancelInvoiceDialog({
  order,
  invoice,
  onClose,
}: {
  order: Pick<OrderDetailDto, "id" | "orderNumber" | "status">;
  invoice: Pick<InvoiceSummaryDto, "id" | "invoiceNumber">;
  onClose: () => void;
}) {
  const mutation = useOrderMutation(order.id, (reason: string) =>
    apiSend<InvoiceDto>("POST", `/invoices/${invoice.id}/cancel`, { reason }),
  );
  // Cancelled and returned orders cannot get a new invoice (POST /invoices → 422), so do not promise one.
  const reissue = canIssueInvoice(order.status)
    ? "You can issue a new invoice afterwards if the order still needs one."
    : (invoiceBlockedReason(order.status, order.orderNumber) ?? "No new invoice can be issued for this order.");
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Cancel invoice ${invoice.invoiceNumber}?`}
      description="Cancelling cannot be undone."
      confirmLabel="Cancel invoice"
      pendingLabel="Cancelling…"
      cancelLabel="Keep invoice"
      destructive
      reason={{
        label: "Reason",
        placeholder: "e.g. Order cancelled by the customer",
        required: true,
        minLength: 3,
        maxLength: 500,
      }}
      onConfirm={async ({ reason }) => {
        await mutation.mutateAsync(reason);
        toast.success(`Invoice ${invoice.invoiceNumber} cancelled.`);
      }}
    >
      <ConsequenceList
        items={["The invoice stays on record, stamped CANCELLED. Its number is kept and never reused.", reissue]}
      />
    </ConfirmDialog>
  );
}
