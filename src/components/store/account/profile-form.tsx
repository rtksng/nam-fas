"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { fieldErrorsFromApiError } from "@/lib/http/client";
import { getErrorMessage, storeSend } from "@/lib/http/store-client";
import type { MyProfileDto } from "@/modules/customer-accounts/customer-accounts.types";

import { FormField, inputClass } from "./form-field";

/** The customer's name and mobile number (both needed once, before the first address or order). */
export function ProfileForm({
  profile,
  submitLabel = "Save",
  onSaved,
}: {
  profile: MyProfileDto;
  submitLabel?: string;
  onSaved: (profile: MyProfileDto) => void;
}) {
  const [name, setName] = React.useState(profile.name);
  const [phone, setPhone] = React.useState((profile.phone ?? "").replace(/^\+91/, ""));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [problem, setProblem] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [saved, setSaved] = React.useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    setSaved(false);
    const local: Record<string, string> = {};
    if (!name.trim()) local.name = "Enter your name.";
    if (!/^(\+?91)?[6-9]\d{9}$/.test(phone.replace(/[\s-]/g, ""))) local.phone = "Enter a 10-digit mobile number.";
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    setPending(true);
    try {
      const updated = await storeSend<MyProfileDto>("PATCH", "/api/customer/me", {
        name: name.trim(),
        phone: phone.trim(),
      });
      setSaved(true);
      onSaved(updated);
    } catch (error) {
      const fieldErrors = Object.fromEntries(
        fieldErrorsFromApiError(error).map((issue) => [issue.path, issue.message]),
      );
      setErrors(fieldErrors);
      setProblem(Object.keys(fieldErrors).length > 0 ? null : getErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
      <FormField label="Your name" error={errors.name}>
        {(props) => (
          <input
            {...props}
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="Mobile number" error={errors.phone} hint="We may call about a cash on delivery order.">
        {(props) => (
          <input
            {...props}
            type="tel"
            autoComplete="tel-national"
            inputMode="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            className={inputClass}
          />
        )}
      </FormField>
      <p className="text-sm text-muted-foreground sm:col-span-2">
        Email: <span className="font-medium text-foreground">{profile.email}</span>
      </p>
      {problem ? (
        <p role="alert" className="text-sm text-destructive sm:col-span-2">
          {problem}
        </p>
      ) : null}
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button type="submit" size="lg" className="h-12 px-7 text-sm tracking-[0.04em]" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </Button>
        {saved ? (
          <span role="status" className="text-sm text-emerald-700">
            Saved
          </span>
        ) : null}
      </div>
    </form>
  );
}
