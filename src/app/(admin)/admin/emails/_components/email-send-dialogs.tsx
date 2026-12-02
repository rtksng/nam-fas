"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Send } from "lucide-react";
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
import { apiSend, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { EMAIL_TYPE_INFO, type EmailMessageDto } from "@/modules/notifications/notifications.types";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function EmailAddressField({
  id,
  value,
  onChange,
  error,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  disabled?: boolean;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Email address</Label>
      <Input
        id={id}
        type="email"
        inputMode="email"
        autoComplete="email"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        disabled={disabled}
      />
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Why sending did not work (the mail server's answer or a server error); not the address field's fault. */
function SendFailure({ title, message }: { title: string; message: string }) {
  return (
    <div role="alert" className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium text-destructive">{title}</p>
        <p className="break-words text-foreground">{message}</p>
      </div>
    </div>
  );
}

/** Sends a copy of a logged order email, optionally to a corrected address. */
export function ResendEmailDialog({
  email,
  open,
  onClose,
}: {
  email: EmailMessageDto | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open && email !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        {email ? <ResendForm key={email.id} email={email} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ResendForm({ email, onDone }: { email: EmailMessageDto; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [address, setAddress] = React.useState(email.toEmail);
  const [error, setError] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const resend = useMutation({
    mutationFn: (toEmail: string) =>
      apiSend<EmailMessageDto>("POST", `/emails/${email.id}/resend`, toEmail === email.toEmail ? {} : { toEmail }),
    onSuccess: async (created) => {
      toast.success("Email queued", { description: `It goes to ${created.toEmail} within a few seconds.` });
      await queryClient.invalidateQueries({ queryKey: queryKeys.emails.all() });
      onDone();
    },
    onError: (cause) => setFailure(getErrorMessage(cause)),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = address.trim();
    setFailure(null);
    if (!EMAIL_PATTERN.test(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    resend.mutate(trimmed);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Send this email again?</DialogTitle>
        <DialogDescription>
          “{EMAIL_TYPE_INFO[email.type].label}”{email.orderNumber ? ` for order ${email.orderNumber}` : ""}, with the
          order&apos;s current details. Correct the address if the customer gave you a new one.
        </DialogDescription>
      </DialogHeader>
      <EmailAddressField
        id="resend-email-address"
        value={address}
        onChange={setAddress}
        error={error}
        disabled={resend.isPending}
      />
      {failure ? <SendFailure title="Could not send this email again" message={failure} /> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={resend.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={resend.isPending}>
          {resend.isPending ? <Spinner aria-hidden="true" /> : <Send aria-hidden="true" />}
          {resend.isPending ? "Sending…" : "Send again"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Sends a test email right away and shows whether it worked. */
export function SendTestEmailDialog({
  open,
  defaultAddress,
  onClose,
}: {
  open: boolean;
  defaultAddress: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        {open ? <TestForm defaultAddress={defaultAddress} onDone={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TestForm({ defaultAddress, onDone }: { defaultAddress: string; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [address, setAddress] = React.useState(defaultAddress);
  const [error, setError] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const send = useMutation({
    mutationFn: (to: string) => apiSend<EmailMessageDto>("POST", "/emails/test", { to }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.emails.all() });
      if (result.status === "SENT") {
        toast.success("Test email sent", {
          description: `Check the inbox of ${result.toEmail} (and its spam folder).`,
        });
        onDone();
      } else {
        setFailure(result.lastError ?? "The mail server did not accept the email.");
      }
    },
    onError: (cause) => setFailure(getErrorMessage(cause)),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = address.trim();
    setFailure(null);
    if (!EMAIL_PATTERN.test(trimmed)) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    send.mutate(trimmed);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Send a test email</DialogTitle>
        <DialogDescription>
          Checks that emails to your customers work. It is sent straight away, from the same address customers see.
        </DialogDescription>
      </DialogHeader>
      <EmailAddressField
        id="test-email-address"
        value={address}
        onChange={setAddress}
        error={error}
        disabled={send.isPending}
      />
      {failure ? <SendFailure title="The test email was not sent" message={failure} /> : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={send.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={send.isPending}>
          {send.isPending ? <Spinner aria-hidden="true" /> : <Send aria-hidden="true" />}
          {send.isPending ? "Sending…" : "Send test email"}
        </Button>
      </DialogFooter>
    </form>
  );
}
