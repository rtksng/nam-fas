"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { CircleCheck, TriangleAlert } from "lucide-react";

import { ErrorState } from "@/components/shared/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import type { EmailSettingsDto } from "@/modules/notifications/notifications.types";

/** Whether emails go out, from which address, and how to set it up when they do not. */
export function EmailSetupStatus({ settings }: { settings: UseQueryResult<EmailSettingsDto> }) {
  if (settings.isPending) {
    return <Skeleton className="h-20 w-full rounded-xl" />;
  }
  if (settings.isError) {
    return (
      <ErrorState
        title="Could not check the email set-up"
        error={settings.error}
        onRetry={() => void settings.refetch()}
        retrying={settings.isFetching}
      />
    );
  }
  const { configured, sender, replyTo } = settings.data;
  if (configured && sender) {
    return (
      <div className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-700" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">Customer emails are on</p>
          <p className="break-words">
            They are sent from <span className="font-medium">{sender.from}</span> through {sender.host}, usually within
            a few seconds of each update.{" "}
            {replyTo ? (
              <>
                Customers&apos; replies go to <span className="font-medium">{replyTo}</span>.
              </>
            ) : (
              "Customers' replies go to the sending address."
            )}{" "}
            Failed emails are tried again automatically (after 1, 5 and 30 minutes).
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-2">
        <p className="font-medium">Customer emails are off: no email account is connected yet</p>
        <p>Nothing is lost by waiting, but customers get no order emails until this is set up. With Gmail:</p>
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          <li>
            In the shop&apos;s Google Account, turn on 2-Step Verification, then create an <em>app password</em>{" "}
            (Security → 2-Step Verification → App passwords).
          </li>
          <li>
            Put these in the server&apos;s <code className="rounded bg-amber-100 px-1">.env</code> file:{" "}
            <code className="rounded bg-amber-100 px-1 break-all">
              SMTP_HOST=&quot;smtp.gmail.com&quot; SMTP_PORT=&quot;465&quot; SMTP_USER=&quot;your Gmail address&quot;
              SMTP_PASSWORD=&quot;the app password&quot; EMAIL_FROM=&quot;Shop name &lt;your Gmail address&gt;&quot;
            </code>{" "}
            Where the host blocks outgoing SMTP (Railway&apos;s Hobby plan does), use Brevo instead:{" "}
            <code className="rounded bg-amber-100 px-1 break-all">
              EMAIL_PROVIDER=&quot;brevo&quot; BREVO_API_KEY=&quot;your Brevo API key&quot;
            </code>{" "}
            with EMAIL_FROM set to a sender confirmed in Brevo.
          </li>
          <li>Restart the app, then press “Send test email”.</li>
        </ol>
        <p>You can already choose below which emails customers will get.</p>
      </div>
    </div>
  );
}
