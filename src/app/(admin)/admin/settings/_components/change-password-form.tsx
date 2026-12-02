"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { Check, Circle, Info } from "lucide-react";
import * as React from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";

import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormTextField } from "@/components/forms/text-field";
import { SectionCard } from "@/components/shared/section-card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ROUTES } from "@/config/constants";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { cn } from "@/lib/utils";

import {
  createPasswordFormSchema,
  EMPTY_PASSWORD_FORM,
  passwordPolicyChecks,
  type PasswordFormValues,
} from "./password-form-model";

/** How long the success message stays before the browser goes to the sign-in page. */
const REDIRECT_DELAY_MS = 1500;

export interface ChangePasswordFormProps {
  /** The signed-in admin's email (password managers pair it with the new password; it may not be the password). */
  email: string;
}

/**
 * Security → change password. On success the API revokes every session and clears the cookie, so the
 * browser goes to the sign-in page.
 */
export function ChangePasswordForm({ email }: ChangePasswordFormProps) {
  const schema = React.useMemo(() => createPasswordFormSchema(email), [email]);
  const form = useForm<PasswordFormValues>({
    resolver: zodResolver(schema),
    defaultValues: EMPTY_PASSWORD_FORM,
    mode: "onTouched",
  });
  const [showPasswords, setShowPasswords] = React.useState(false);
  const [changed, setChanged] = React.useState(false);
  const newPassword = useWatch({ control: form.control, name: "newPassword" });
  const checks = passwordPolicyChecks(newPassword ?? "");
  const showToggleId = React.useId();
  const policyId = React.useId();

  const mutation = useMutation({
    mutationFn: (values: PasswordFormValues) =>
      apiSend("POST", "/auth/change-password", {
        currentPassword: values.currentPassword,
        newPassword: values.newPassword,
      }),
    // The submitted passwords are the mutation's variables: drop them as soon as the form is gone.
    gcTime: 0,
    onSuccess: () => {
      setChanged(true);
      toast.success("Password changed", {
        description: "You have been signed out everywhere. Sign in again with your new password.",
      });
      window.setTimeout(() => window.location.assign(ROUTES.login), REDIRECT_DELAY_MS);
    },
    onError: (error) => {
      // Wrong current password → shown under that field; anything else (rate limit, …) at the top of the form.
      if (applyApiFieldErrors(form, error)) return;
      form.setError("root.server", { type: "server", message: getErrorMessage(error) });
    },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await mutation.mutateAsync(values);
    } catch {
      return; // Shown by onError; the typed values stay so the admin can correct them.
    }
    // Changed: the passwords are not needed any more, so they are not kept in the (disabled) inputs.
    form.reset(EMPTY_PASSWORD_FORM);
  });

  const fieldType = showPasswords ? "text" : "password";

  return (
    <SectionCard id="security" title="Security" description="Change the password you use to sign in to this admin.">
      <form onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-5" aria-label="Change password">
        {/* Lets password managers save the new password for the right account. */}
        <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
        <FormErrorSummary control={form.control} />
        {changed ? (
          <p
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"
          >
            Password changed. Taking you to the sign-in page…
          </p>
        ) : null}
        <FormTextField
          control={form.control}
          name="currentPassword"
          label="Current password"
          type={fieldType}
          autoComplete="current-password"
          maxLength={128}
          required
          disabled={changed}
        />
        <FormTextField
          control={form.control}
          name="newPassword"
          label="New password"
          type={fieldType}
          autoComplete="new-password"
          maxLength={128}
          required
          disabled={changed}
          description="See the checklist below."
        />
        <div id={policyId} hidden={changed} className="-mt-2 rounded-lg bg-muted/40 px-3 py-2.5 text-sm">
          <p className="mb-1.5 font-medium text-foreground">Your new password needs:</p>
          <ul className="flex flex-col gap-1">
            {checks.map((check) => (
              <li
                key={check.id}
                className={cn("flex items-center gap-2", check.met ? "text-emerald-700" : "text-muted-foreground")}
              >
                {check.met ? (
                  <Check className="size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <Circle className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                {check.label}
                <span className="sr-only">{check.met ? " — done" : " — not yet"}</span>
              </li>
            ))}
            <li className="flex items-center gap-2 text-muted-foreground">
              <Info className="size-3.5 shrink-0" aria-hidden="true" />
              Different from your current password and your email address
            </li>
          </ul>
        </div>
        <FormTextField
          control={form.control}
          name="confirmPassword"
          label="Confirm new password"
          type={fieldType}
          autoComplete="new-password"
          maxLength={128}
          required
          disabled={changed}
        />
        <div className="flex items-center gap-2">
          <Checkbox
            id={showToggleId}
            checked={showPasswords}
            onCheckedChange={(checked) => setShowPasswords(checked === true)}
          />
          <Label htmlFor={showToggleId} className="font-normal">
            Show passwords
          </Label>
        </div>
        <p className="text-sm text-muted-foreground">
          After the change you will be signed out on every device, including this one, and need to sign in again with
          the new password.
        </p>
        <FormActions
          control={form.control}
          isPending={mutation.isPending}
          disabled={changed}
          submitLabel="Change password"
          pendingLabel="Changing…"
          className="justify-start"
        />
      </form>
    </SectionCard>
  );
}
