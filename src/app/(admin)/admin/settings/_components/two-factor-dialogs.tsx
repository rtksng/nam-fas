"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Copy } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { apiSend, isApiError } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";

import { QrCode } from "./qr-code";
import { RecoveryCodesPanel } from "./recovery-codes-panel";
import {
  dialogErrorsFrom,
  type DialogErrors,
  isAppCode,
  NO_DIALOG_ERRORS,
  type RecoveryCodesDto,
  type TwoFactorSetupDto,
} from "./two-factor-model";

// ───────────── Shared pieces ─────────────

function DialogField({
  id,
  label,
  error,
  description,
  ...input
}: { id: string; label: string; error?: string; description?: string } & React.ComponentProps<typeof Input>) {
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;
  const describedBy = [description ? descriptionId : null, error ? errorId : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy || undefined} {...input} />
      {description ? (
        <p id={descriptionId} className="text-sm text-muted-foreground">
          {description}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function FormProblem({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <p className="text-foreground">{message}</p>
    </div>
  );
}

function SubmitButton({
  pending,
  label,
  pendingLabel,
  ...props
}: React.ComponentProps<typeof Button> & {
  pending: boolean;
  label: string;
  pendingLabel: string;
}) {
  return (
    <Button type="submit" disabled={pending} aria-busy={pending || undefined} {...props}>
      {pending ? <Spinner aria-hidden="true" /> : null}
      {pending ? pendingLabel : label}
    </Button>
  );
}

/** Lets password managers pair a password typed in a dialog with the right account. */
function UsernameHint({ email }: { email: string }) {
  return <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />;
}

/**
 * A dialog that cannot be closed by Escape, a click outside or the close button while `locked` (the
 * recovery codes are on screen and must be saved first).
 */
function GuardedDialog({
  open,
  locked,
  onClose,
  children,
}: {
  open: boolean;
  locked: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !locked && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg" showCloseButton={!locked}>
        {children}
      </DialogContent>
    </Dialog>
  );
}

// ───────────── Turning it on ─────────────

type SetupStage =
  | { name: "password"; notice: string | null }
  | { name: "scan"; setup: TwoFactorSetupDto }
  | { name: "codes"; codes: string[] };

/** Password → QR code (or key) and first code → recovery codes. */
export function TwoFactorSetupDialog({ open, email, onClose }: { open: boolean; email: string; onClose: () => void }) {
  const [stage, setStage] = React.useState<SetupStage>({ name: "password", notice: null });

  function close() {
    setStage({ name: "password", notice: null });
    onClose();
  }

  return (
    <GuardedDialog open={open} locked={stage.name === "codes"} onClose={close}>
      {stage.name === "password" ? (
        <SetupPasswordStep
          email={email}
          notice={stage.notice}
          onCancel={close}
          onReady={(setup) => setStage({ name: "scan", setup })}
        />
      ) : stage.name === "scan" ? (
        <SetupScanStep
          setup={stage.setup}
          onCancel={close}
          onEnabled={(codes) => setStage({ name: "codes", codes })}
          onRestart={(notice) => setStage({ name: "password", notice })}
        />
      ) : (
        <>
          <DialogHeader>
            <DialogTitle>Two-step sign-in is on</DialogTitle>
            <DialogDescription>
              From now on, signing in asks for a code from the app after your password. Any other device that was signed
              in has been signed out.
            </DialogDescription>
          </DialogHeader>
          <RecoveryCodesPanel codes={stage.codes} onDone={close} />
        </>
      )}
    </GuardedDialog>
  );
}

function SetupPasswordStep({
  email,
  notice,
  onCancel,
  onReady,
}: {
  email: string;
  notice: string | null;
  onCancel: () => void;
  onReady: (setup: TwoFactorSetupDto) => void;
}) {
  const [password, setPassword] = React.useState("");
  const [errors, setErrors] = React.useState<DialogErrors>(notice ? { fields: {}, form: notice } : NO_DIALOG_ERRORS);
  const start = useMutation({
    mutationFn: (value: string) => apiSend<TwoFactorSetupDto>("POST", "/auth/two-factor/setup", { password: value }),
    // The password is the mutation's variable: drop it as soon as the request is over.
    gcTime: 0,
    onSuccess: (setup) => onReady(setup),
    onError: (error) => setErrors(dialogErrorsFrom(error, ["password"])),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password) {
      setErrors({ fields: { password: "Enter your password." }, form: null });
      return;
    }
    setErrors(NO_DIALOG_ERRORS);
    start.mutate(password);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Turn on two-step sign-in</DialogTitle>
        <DialogDescription>
          You will need an authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator.
          First, confirm it is you.
        </DialogDescription>
      </DialogHeader>
      <UsernameHint email={email} />
      <FormProblem message={errors.form} />
      <DialogField
        id="two-step-setup-password"
        label="Your password"
        type="password"
        autoComplete="current-password"
        maxLength={128}
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={errors.fields.password}
        disabled={start.isPending}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={start.isPending}>
          Cancel
        </Button>
        <SubmitButton pending={start.isPending} label="Continue" pendingLabel="Checking…" />
      </DialogFooter>
    </form>
  );
}

function SetupScanStep({
  setup,
  onCancel,
  onEnabled,
  onRestart,
}: {
  setup: TwoFactorSetupDto;
  onCancel: () => void;
  onEnabled: (codes: string[]) => void;
  onRestart: (notice: string) => void;
}) {
  const queryClient = useQueryClient();
  const [code, setCode] = React.useState("");
  const [errors, setErrors] = React.useState<DialogErrors>(NO_DIALOG_ERRORS);
  const enable = useMutation({
    mutationFn: (value: string) => apiSend<RecoveryCodesDto>("POST", "/auth/two-factor/enable", { code: value }),
    onSuccess: async (result) => {
      onEnabled(result.recoveryCodes);
      toast.success("Two-step sign-in is on.");
      await queryClient.invalidateQueries({ queryKey: queryKeys.twoFactor() });
    },
    onError: (error) => {
      // Expired or changed set-up: back to the start, with the reason.
      if (isApiError(error, "BUSINESS_RULE_VIOLATION")) onRestart(error.message);
      else setErrors(dialogErrorsFrom(error, ["code"]));
    },
  });

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(setup.secret.replace(/\s/g, ""));
      toast.success("Key copied.");
    } catch {
      toast.error("Could not copy. Type the key into the app instead.");
    }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!isAppCode(code)) {
      setErrors({ fields: { code: "Enter the 6-digit code the app shows." }, form: null });
      return;
    }
    setErrors(NO_DIALOG_ERRORS);
    enable.mutate(code.trim());
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Add this shop to your authenticator app</DialogTitle>
        <DialogDescription>
          In the app, choose to add an account, then scan the QR code. The app then shows a new 6-digit code every 30
          seconds.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
        <QrCode value={setup.uri} label="QR code to scan with your authenticator app" className="size-52 shrink-0" />
        <div className="flex min-w-0 flex-col gap-2 text-sm">
          <p className="font-medium text-foreground">Can&apos;t scan it?</p>
          <p className="text-muted-foreground">
            Choose &quot;Enter a setup key&quot; in the app and type this key (time-based):
          </p>
          <code className="rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-sm tracking-wide break-words select-all">
            {setup.secret}
          </code>
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => void copyKey()}>
            <Copy aria-hidden="true" />
            Copy key
          </Button>
        </div>
      </div>
      <FormProblem message={errors.form} />
      <DialogField
        id="two-step-setup-code"
        label="6-digit code from the app"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        placeholder="123 456"
        className="font-mono tracking-wider"
        autoFocus
        value={code}
        onChange={(event) => setCode(event.target.value)}
        error={errors.fields.code}
        disabled={enable.isPending}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={enable.isPending}>
          Cancel
        </Button>
        <SubmitButton pending={enable.isPending} label="Turn on" pendingLabel="Turning on…" />
      </DialogFooter>
    </form>
  );
}

// ───────────── Turning it off ─────────────

/** Password and an app or recovery code. */
export function TwoFactorDisableDialog({
  open,
  email,
  onClose,
}: {
  open: boolean;
  email: string;
  onClose: () => void;
}) {
  return (
    <GuardedDialog open={open} locked={false} onClose={onClose}>
      {open ? <DisableForm email={email} onDone={onClose} /> : null}
    </GuardedDialog>
  );
}

function DisableForm({ email, onDone }: { email: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [errors, setErrors] = React.useState<DialogErrors>(NO_DIALOG_ERRORS);
  const disable = useMutation({
    mutationFn: (values: { password: string; code: string }) => apiSend("POST", "/auth/two-factor/disable", values),
    gcTime: 0,
    onSuccess: async () => {
      toast.success("Two-step sign-in is off.", {
        description: "Any other device that was signed in has been signed out.",
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.twoFactor() });
      onDone();
    },
    onError: (error) => setErrors(dialogErrorsFrom(error, ["password", "code"])),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const fields: DialogErrors["fields"] = {};
    if (!password) fields.password = "Enter your password.";
    if (!code.trim()) fields.code = "Enter a code from the app, or a recovery code.";
    if (Object.keys(fields).length > 0) {
      setErrors({ fields, form: null });
      return;
    }
    setErrors(NO_DIALOG_ERRORS);
    disable.mutate({ password, code: code.trim() });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Turn off two-step sign-in?</DialogTitle>
        <DialogDescription>
          Signing in will need only your password again, and your recovery codes stop working. Any other device that is
          signed in will be signed out.
        </DialogDescription>
      </DialogHeader>
      <UsernameHint email={email} />
      <FormProblem message={errors.form} />
      <DialogField
        id="two-step-disable-password"
        label="Your password"
        type="password"
        autoComplete="current-password"
        maxLength={128}
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        error={errors.fields.password}
        disabled={disable.isPending}
      />
      <DialogField
        id="two-step-disable-code"
        label="Code from the app, or a recovery code"
        type="text"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={24}
        className="font-mono tracking-wider"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        error={errors.fields.code}
        disabled={disable.isPending}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={disable.isPending}>
          Keep it on
        </Button>
        <SubmitButton pending={disable.isPending} label="Turn off" pendingLabel="Turning off…" variant="destructive" />
      </DialogFooter>
    </form>
  );
}

// ───────────── New recovery codes ─────────────

/** An app or recovery code → 10 new codes (the old ones stop working). */
export function NewRecoveryCodesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [codes, setCodes] = React.useState<string[] | null>(null);

  function close() {
    setCodes(null);
    onClose();
  }

  return (
    <GuardedDialog open={open} locked={codes !== null} onClose={close}>
      {codes ? (
        <>
          <DialogHeader>
            <DialogTitle>Your new recovery codes</DialogTitle>
            <DialogDescription>The old recovery codes no longer work.</DialogDescription>
          </DialogHeader>
          <RecoveryCodesPanel codes={codes} onDone={close} />
        </>
      ) : open ? (
        <NewCodesForm onCancel={close} onMade={setCodes} />
      ) : null}
    </GuardedDialog>
  );
}

function NewCodesForm({ onCancel, onMade }: { onCancel: () => void; onMade: (codes: string[]) => void }) {
  const queryClient = useQueryClient();
  const [code, setCode] = React.useState("");
  const [errors, setErrors] = React.useState<DialogErrors>(NO_DIALOG_ERRORS);
  const regenerate = useMutation({
    mutationFn: (value: string) =>
      apiSend<RecoveryCodesDto>("POST", "/auth/two-factor/recovery-codes", { code: value }),
    onSuccess: async (result) => {
      onMade(result.recoveryCodes);
      await queryClient.invalidateQueries({ queryKey: queryKeys.twoFactor() });
    },
    onError: (error) => setErrors(dialogErrorsFrom(error, ["code"])),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!code.trim()) {
      setErrors({ fields: { code: "Enter the 6-digit code from the app." }, form: null });
      return;
    }
    setErrors(NO_DIALOG_ERRORS);
    regenerate.mutate(code.trim());
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Make new recovery codes?</DialogTitle>
        <DialogDescription>
          You get 10 new codes. Your current recovery codes stop working as soon as the new ones are made.
        </DialogDescription>
      </DialogHeader>
      <FormProblem message={errors.form} />
      <DialogField
        id="two-step-new-codes-code"
        label="6-digit code from the app"
        description="No phone at hand? A recovery code works here too."
        type="text"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={24}
        className="font-mono tracking-wider"
        autoFocus
        value={code}
        onChange={(event) => setCode(event.target.value)}
        error={errors.fields.code}
        disabled={regenerate.isPending}
      />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={regenerate.isPending}>
          Cancel
        </Button>
        <SubmitButton pending={regenerate.isPending} label="Make new codes" pendingLabel="Making codes…" />
      </DialogFooter>
    </form>
  );
}
