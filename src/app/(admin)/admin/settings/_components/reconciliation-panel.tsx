"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { DateTimeText } from "@/components/shared/date-time-text";
import { ErrorState } from "@/components/shared/error-state";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet, apiSend, getErrorMessage } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import { queryKeys } from "@/lib/query-keys";
import type { ReconciliationRunDto } from "@/modules/razorpay/razorpay.types";
import { RECONCILIATION_HOUR, reconciliationDayLabel } from "@/modules/razorpay/reconciliation.rules";

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** "3 payments and 1 refund checked." */
function checkedText(run: ReconciliationRunDto): string {
  return `${plural(run.paymentsChecked, "payment")} and ${plural(run.refundsChecked, "refund")} checked.`;
}

/**
 * Settings → Online payments → Daily check with Razorpay: the latest day's result (what differs, and what
 * the check recorded itself), the days before, and "Check yesterday now".
 */
export function ReconciliationPanel() {
  const queryClient = useQueryClient();
  const runs = useQuery({
    queryKey: queryKeys.payments.reconciliations(),
    queryFn: ({ signal }) =>
      apiGet<ReconciliationRunDto[]>("/payments/razorpay/reconciliations", undefined, { signal }),
  });
  const check = useMutation({
    mutationFn: () => apiSend<ReconciliationRunDto>("POST", "/payments/razorpay/reconciliations", {}),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.payments.reconciliations() }),
  });

  async function checkYesterday() {
    try {
      const run = await check.mutateAsync();
      const day = reconciliationDayLabel(run.day);
      if (run.status === "MATCHED") toast.success(`${day}: everything matched.`);
      else toast.warning(`${day}: ${plural(run.differences.length, "difference")}. See the list below.`);
    } catch (error) {
      toast.error("The check could not run.", { description: getErrorMessage(error) });
    }
  }

  const [latest, ...older] = runs.data ?? [];
  return (
    <section className="flex flex-col gap-3 border-t pt-4" aria-labelledby="daily-check-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="daily-check-title" className="text-sm font-medium">
            Daily check with Razorpay
          </h3>
          <p className="text-xs text-muted-foreground">
            Every night after {RECONCILIATION_HOUR} am, yesterday&apos;s Razorpay payments and refunds are compared with
            the shop&apos;s. Anything a missed message from Razorpay would have recorded is recorded, and you get an
            email if something still differs.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={check.isPending} onClick={() => void checkYesterday()}>
          <RefreshCw aria-hidden="true" className={check.isPending ? "animate-spin" : undefined} />
          {check.isPending ? "Checking…" : "Check yesterday now"}
        </Button>
      </div>
      {runs.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : runs.isError ? (
        <ErrorState
          bordered={false}
          className="py-2"
          title="The daily checks could not be loaded"
          error={runs.error}
          onRetry={() => void runs.refetch()}
          retrying={runs.isFetching}
        />
      ) : latest ? (
        <>
          <LatestRun run={latest} />
          {older.length > 0 ? <EarlierRuns runs={older.slice(0, 6)} /> : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          No day has been checked yet: the first check runs after {RECONCILIATION_HOUR} am.
        </p>
      )}
    </section>
  );
}

function LatestRun({ run }: { run: ReconciliationRunDto }) {
  const day = reconciliationDayLabel(run.day);
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{day}</span>
        <StatusBadge kind="reconciliation" status={run.status} />
      </div>
      {run.status === "MATCHED" ? (
        <p className="text-muted-foreground">Everything matched. {checkedText(run)}</p>
      ) : run.status === "DIFFERENCES" ? (
        <>
          <p className="text-muted-foreground">
            {checkedText(run)} {plural(run.differences.length, "thing")} still{" "}
            {run.differences.length === 1 ? "differs" : "differ"}:
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-amber-950" aria-label="Differences">
            {run.differences.map((difference, index) => (
              <li key={`${difference.razorpayId ?? "x"}-${index}`} className="break-words">
                {difference.text}
              </li>
            ))}
          </ul>
        </>
      ) : run.status === "FAILED" ? (
        <p className="break-words text-destructive">
          Could not compare: {run.lastError ?? "Razorpay could not be reached."} Tried {plural(run.attempts, "time")};
          the shop tries again every 30 minutes.
        </p>
      ) : (
        <p className="text-muted-foreground">Checking now…</p>
      )}
      {run.fixed.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          The check recorded{" "}
          {run.fixed
            .map(
              (fix) =>
                `${fix.kind === "PAYMENT_RECORDED" ? "a payment" : "a refund"} of ${formatINR(fix.amount)}${fix.orderNumber ? ` (order ${fix.orderNumber})` : ""}`,
            )
            .join(", ")}{" "}
          that a missed message from Razorpay would have recorded.
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {run.manual ? "Checked by hand" : "Checked automatically"}{" "}
        <DateTimeText value={run.finishedAt ?? run.updatedAt} />.
      </p>
    </div>
  );
}

function EarlierRuns({ runs }: { runs: ReconciliationRunDto[] }) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Earlier daily checks">
      {runs.map((run) => (
        <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            {reconciliationDayLabel(run.day)}
            {run.status === "DIFFERENCES" ? ` · ${plural(run.differences.length, "difference")}` : null}
          </span>
          <StatusBadge kind="reconciliation" status={run.status} />
        </li>
      ))}
    </ul>
  );
}
