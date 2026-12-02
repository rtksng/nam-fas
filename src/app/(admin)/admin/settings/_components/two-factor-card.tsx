"use client";

import { useQuery } from "@tanstack/react-query";
import { KeyRound, Mail, MailWarning, ShieldAlert, ShieldCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { DateText } from "@/components/shared/date-time-text";
import { ErrorState } from "@/components/shared/error-state";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ROUTES } from "@/config/constants";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";

import { NewRecoveryCodesDialog, TwoFactorDisableDialog, TwoFactorSetupDialog } from "./two-factor-dialogs";
import { recoveryCodesSummary, type TwoFactorStatusDto } from "./two-factor-model";

type OpenDialog = "setup" | "disable" | "codes" | null;

/** Settings → Two-step sign-in: the status, and turning it on or off or making new recovery codes. */
export function TwoFactorCard({ email }: { email: string }) {
  const status = useQuery({
    queryKey: queryKeys.twoFactor(),
    queryFn: ({ signal }) => apiGet<TwoFactorStatusDto>("/auth/two-factor", undefined, { signal }),
  });
  const [dialog, setDialog] = React.useState<OpenDialog>(null);
  const close = () => setDialog(null);

  return (
    <SectionCard
      id="two-step"
      title="Two-step sign-in"
      description="Ask for a code from an app on your phone as well as your password, so a stolen password alone cannot open this admin."
    >
      {status.data ? (
        <div className="flex flex-col gap-5">
          {status.data.enabled ? (
            <EnabledState
              status={status.data}
              onNewCodes={() => setDialog("codes")}
              onTurnOff={() => setDialog("disable")}
            />
          ) : (
            <DisabledState onTurnOn={() => setDialog("setup")} />
          )}
          <SecurityAlertsNote alertsTo={status.data.alertsTo} />
        </div>
      ) : status.isError ? (
        <ErrorState
          title="The two-step sign-in status could not be loaded"
          error={status.error}
          onRetry={() => void status.refetch()}
          retrying={status.isFetching}
          bordered={false}
        />
      ) : (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-full max-w-md" />
          <Skeleton className="h-9 w-56" />
        </div>
      )}

      <TwoFactorSetupDialog open={dialog === "setup"} email={email} onClose={close} />
      <TwoFactorDisableDialog open={dialog === "disable"} email={email} onClose={close} />
      <NewRecoveryCodesDialog open={dialog === "codes"} onClose={close} />
    </SectionCard>
  );
}

/** Where the security alerts go (the admin's own address), or how to get them. */
function SecurityAlertsNote({ alertsTo }: { alertsTo: string | null }) {
  return (
    <div className="flex max-w-2xl items-start gap-2 border-t pt-4 text-sm text-muted-foreground">
      {alertsTo ? (
        <Mail className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <MailWarning className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
      )}
      {alertsTo ? (
        <p>
          Security alerts are emailed to <span className="font-medium break-all text-foreground">{alertsTo}</span>: a
          sign-in from a new browser, changes to your password or two-step sign-in, used recovery codes and repeated
          failed sign-ins.
        </p>
      ) : (
        <p>
          Security alerts (a sign-in from a new browser, password and two-step changes) are emailed once email is set up
          on the{" "}
          <Link href={ROUTES.emails} className="font-medium text-primary underline-offset-4 hover:underline">
            Customer emails
          </Link>{" "}
          page.
        </p>
      )}
    </div>
  );
}

function StatusLine({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-lg",
          on ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700",
        )}
      >
        {on ? (
          <ShieldCheck className="size-4" aria-hidden="true" />
        ) : (
          <ShieldAlert className="size-4" aria-hidden="true" />
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5 text-sm">{children}</div>
    </div>
  );
}

function DisabledState({ onTurnOn }: { onTurnOn: () => void }) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <StatusLine on={false}>
        <p className="font-medium text-foreground">Off</p>
        <p className="text-muted-foreground">
          Anyone who learns your password can sign in. With two-step sign-in, they would also need your phone.
        </p>
      </StatusLine>
      <p className="text-sm text-muted-foreground">
        You need a free authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator.
        Turning it on signs out every other device.
      </p>
      <div>
        <Button type="button" onClick={onTurnOn}>
          <ShieldCheck aria-hidden="true" />
          Turn on two-step sign-in
        </Button>
      </div>
    </div>
  );
}

function EnabledState({
  status,
  onNewCodes,
  onTurnOff,
}: {
  status: TwoFactorStatusDto;
  onNewCodes: () => void;
  onTurnOff: () => void;
}) {
  const codes = recoveryCodesSummary(status);
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <StatusLine on>
        <p className="font-medium text-foreground">
          On{" "}
          <span className="font-normal text-muted-foreground">
            since <DateText value={status.enabledAt} />
          </span>
        </p>
        <p className="text-muted-foreground">
          Signing in asks for a code from your authenticator app after the password.
        </p>
      </StatusLine>
      <p
        role={codes.tone === "ok" ? undefined : "status"}
        className={cn(
          "flex items-start gap-2 text-sm",
          codes.tone === "ok" ? "text-muted-foreground" : "rounded-lg border px-3 py-2.5",
          codes.tone === "low" && "border-amber-200 bg-amber-50 text-amber-900",
          codes.tone === "none" && "border-destructive/30 bg-destructive/5 text-destructive",
        )}
      >
        {codes.tone === "ok" ? (
          <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        ) : (
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        )}
        {codes.text}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={onNewCodes}>
          <KeyRound aria-hidden="true" />
          New recovery codes
        </Button>
        <Button type="button" variant="outline" onClick={onTurnOff} className="text-destructive hover:text-destructive">
          Turn off
        </Button>
      </div>
    </div>
  );
}
