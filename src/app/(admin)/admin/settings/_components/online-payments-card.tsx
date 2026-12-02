"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Copy, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { ErrorState } from "@/components/shared/error-state";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { RazorpayStatusDto } from "@/modules/razorpay/razorpay.types";

import { ReconciliationPanel } from "./reconciliation-panel";

const CODE = "rounded bg-amber-100 px-1 break-all";

/**
 * Settings → Online payments: whether Razorpay is connected (test or live keys), whether its webhook is
 * set up, the daily check with Razorpay, and the steps for whatever is missing. The keys themselves live
 * only in the server's .env.
 */
export function OnlinePaymentsCard() {
  const status = useQuery({
    queryKey: queryKeys.payments.razorpay(),
    queryFn: ({ signal }) => apiGet<RazorpayStatusDto>("/payments/razorpay", undefined, { signal }),
  });
  return (
    <SectionCard
      id="online-payments"
      title="Online payments"
      description="Razorpay payment links for WhatsApp and Instagram orders, and refunds through Razorpay."
    >
      {status.isPending ? (
        <Skeleton className="h-24 w-full rounded-xl" />
      ) : status.isError ? (
        <ErrorState
          bordered={false}
          title="Could not check the Razorpay set-up"
          error={status.error}
          onRetry={() => void status.refetch()}
          retrying={status.isFetching}
        />
      ) : status.data.configured ? (
        <Connected status={status.data} />
      ) : (
        <NotConnected />
      )}
    </SectionCard>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copied.");
  } catch {
    toast.error("Could not copy. Select the text and copy it yourself.");
  }
}

function Connected({ status }: { status: RazorpayStatusDto }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">
            Razorpay is connected{status.mode === "test" ? " with test keys" : " with live keys"}
          </p>
          <p>
            {status.mode === "test"
              ? "Test mode: payment links and refunds work, but no real money moves. Pay test links with the UPI id success@razorpay. Razorpay allows 30 test links in all."
              : "Live mode: payment links take real money, and refunds send real money back."}{" "}
            Make a link from an order&apos;s Payments section.
          </p>
        </div>
      </div>
      {status.webhookConfigured ? (
        <p className="text-sm text-muted-foreground">
          The webhook is set up, so payments and refunds are recorded within seconds. The shop also checks open links
          every two hours, in case a message from Razorpay goes missing.
        </p>
      ) : (
        <WebhookSteps status={status} />
      )}
      <ReconciliationPanel />
    </div>
  );
}

function WebhookSteps({ status }: { status: RazorpayStatusDto }) {
  return (
    <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-medium">The Razorpay webhook is not set up yet</p>
        <p>
          Payments still get recorded: the shop checks open links every 10 minutes, and “Check payment” on an order
          checks at once. With the webhook, they are recorded within seconds. Set it up once the shop runs on its public
          address (Razorpay cannot reach a computer at home):
        </p>
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          <li>
            In the Razorpay Dashboard, open Account &amp; Settings → Webhooks → Add new webhook, and enter this address:{" "}
            {status.webhookUrl ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <code className={CODE}>{status.webhookUrl}</code>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void copyText(status.webhookUrl ?? "")}
                >
                  <Copy aria-hidden="true" />
                  Copy
                </Button>
              </span>
            ) : (
              <>
                your shop&apos;s address followed by <code className={CODE}>/api/webhooks/razorpay</code>
              </>
            )}
          </li>
          <li>
            Make up a secret of at least 32 characters (for example with a password manager) and type it in as the
            webhook secret.
          </li>
          <li>
            Tick these events:{" "}
            {status.webhookEvents.map((event, index) => (
              <span key={event}>
                <code className={CODE}>{event}</code>
                {index < status.webhookEvents.length - 1 ? ", " : "."}
              </span>
            ))}
          </li>
          <li>
            Put the same secret in the server&apos;s <code className={CODE}>.env</code> file as{" "}
            <code className={CODE}>RAZORPAY_WEBHOOK_SECRET=&quot;…&quot;</code>, then restart the app.
          </li>
        </ol>
      </div>
    </div>
  );
}

function NotConnected() {
  return (
    <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-medium">Online payments are off: Razorpay is not connected yet</p>
        <p>
          Orders work as before; you just cannot send payment links. To connect Razorpay (start with test keys, which
          move no real money):
        </p>
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          <li>Sign in to the Razorpay Dashboard (dashboard.razorpay.com) and switch to Test mode.</li>
          <li>
            Open Account &amp; Settings → API keys, and generate a key. Keep the secret safe: Razorpay shows it once.
          </li>
          <li>
            Put both in the server&apos;s <code className={CODE}>.env</code> file:{" "}
            <code className={CODE}>RAZORPAY_KEY_ID=&quot;rzp_test_…&quot; RAZORPAY_KEY_SECRET=&quot;…&quot;</code>
          </li>
          <li>Restart the app. This card then shows the webhook steps.</li>
        </ol>
        <p>Live keys (rzp_live_…) are accepted only on the production server, so a test copy never takes real money.</p>
      </div>
    </div>
  );
}
