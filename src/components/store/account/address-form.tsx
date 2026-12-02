"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { fieldErrorsFromApiError } from "@/lib/http/client";
import { getErrorMessage, storeSend } from "@/lib/http/store-client";
import { INDIAN_STATES } from "@/lib/validation/indian-states";
import type { CustomerAddressDto } from "@/modules/customers/customers.types";

import { FormField, inputClass } from "./form-field";

interface Values {
  label: string;
  name: string;
  phone: string;
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  pincode: string;
  isDefault: boolean;
}

function startValues(address: CustomerAddressDto | null, fallback: { name: string; phone: string | null }): Values {
  return {
    label: address?.label ?? "",
    name: address?.name ?? fallback.name,
    phone: (address?.phone ?? fallback.phone ?? "").replace(/^\+91/, ""),
    line1: address?.line1 ?? "",
    line2: address?.line2 ?? "",
    landmark: address?.landmark ?? "",
    city: address?.city ?? "",
    state: address?.state ?? "",
    pincode: address?.pincode ?? "",
    isDefault: address?.isDefault ?? false,
  };
}

/** Checks before sending (the server checks everything again). */
function localProblems(values: Values): Record<string, string> {
  const problems: Record<string, string> = {};
  if (!values.name.trim()) problems.name = "Enter the name of the person receiving the parcel.";
  if (!/^(\+?91)?[6-9]\d{9}$/.test(values.phone.replace(/[\s-]/g, "")))
    problems.phone = "Enter a 10-digit mobile number.";
  if (!values.line1.trim()) problems.line1 = "Enter the house number and street.";
  if (!values.city.trim()) problems.city = "Enter the town or city.";
  if (!values.state) problems.state = "Choose the state.";
  if (!/^[1-9]\d{5}$/.test(values.pincode)) problems.pincode = "Enter the 6-digit PIN code.";
  return problems;
}

/** Add or change a delivery address (India). */
export function AddressForm({
  address = null,
  fallback,
  showDefault = false,
  submitLabel,
  onSaved,
  onCancel,
}: {
  address?: CustomerAddressDto | null;
  /** The customer's own name and phone, to start a new address with. */
  fallback: { name: string; phone: string | null };
  showDefault?: boolean;
  submitLabel?: string;
  onSaved: (address: CustomerAddressDto) => void;
  onCancel?: () => void;
}) {
  const [values, setValues] = React.useState(() => startValues(address, fallback));
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [problem, setProblem] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const set = (key: keyof Values) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setValues((current) => ({
      ...current,
      [key]: event.target.type === "checkbox" ? (event.target as HTMLInputElement).checked : event.target.value,
    }));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    const local = localProblems(values);
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    const body = {
      label: values.label.trim() || null,
      name: values.name.trim(),
      phone: values.phone.trim(),
      line1: values.line1.trim(),
      line2: values.line2.trim() || null,
      landmark: values.landmark.trim() || null,
      city: values.city.trim(),
      state: values.state,
      pincode: values.pincode,
      country: "India",
      ...(showDefault ? { isDefault: values.isDefault } : {}),
    };
    setPending(true);
    try {
      const saved = address
        ? await storeSend<CustomerAddressDto>("PATCH", `/api/customer/addresses/${address.id}`, body)
        : await storeSend<CustomerAddressDto>("POST", "/api/customer/addresses", {
            ...body,
            label: body.label ?? undefined,
            line2: body.line2 ?? undefined,
            landmark: body.landmark ?? undefined,
          });
      onSaved(saved);
    } catch (error) {
      const fieldErrors = Object.fromEntries(
        fieldErrorsFromApiError(error).map((issue) => [issue.path.split(".")[0], issue.message]),
      );
      setErrors(fieldErrors);
      setProblem(
        Object.keys(fieldErrors).length > 0 ? "Please check the fields marked below." : getErrorMessage(error),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
      <FormField label="Full name" error={errors.name}>
        {(props) => (
          <input {...props} autoComplete="name" value={values.name} onChange={set("name")} className={inputClass} />
        )}
      </FormField>
      <FormField label="Mobile number" error={errors.phone} hint="For the courier, if they cannot find you.">
        {(props) => (
          <input
            {...props}
            type="tel"
            autoComplete="tel-national"
            inputMode="tel"
            value={values.phone}
            onChange={set("phone")}
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="House number and street" error={errors.line1} className="sm:col-span-2">
        {(props) => (
          <input
            {...props}
            autoComplete="address-line1"
            value={values.line1}
            onChange={set("line1")}
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="Area or locality (optional)" error={errors.line2}>
        {(props) => (
          <input
            {...props}
            autoComplete="address-line2"
            value={values.line2}
            onChange={set("line2")}
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="Landmark (optional)" error={errors.landmark}>
        {(props) => <input {...props} value={values.landmark} onChange={set("landmark")} className={inputClass} />}
      </FormField>
      <FormField label="Town or city" error={errors.city}>
        {(props) => (
          <input
            {...props}
            autoComplete="address-level2"
            value={values.city}
            onChange={set("city")}
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="PIN code" error={errors.pincode}>
        {(props) => (
          <input
            {...props}
            autoComplete="postal-code"
            inputMode="numeric"
            maxLength={6}
            value={values.pincode}
            onChange={(event) =>
              setValues((current) => ({ ...current, pincode: event.target.value.replace(/\D/g, "").slice(0, 6) }))
            }
            className={inputClass}
          />
        )}
      </FormField>
      <FormField label="State" error={errors.state}>
        {(props) => (
          <select
            {...props}
            autoComplete="address-level1"
            value={values.state}
            onChange={set("state")}
            className={inputClass}
          >
            <option value="">Choose…</option>
            {INDIAN_STATES.map((state) => (
              <option key={state.code} value={state.name}>
                {state.name}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <FormField label="Name this address (optional)" error={errors.label} hint="For example Home or Office.">
        {(props) => (
          <input {...props} maxLength={40} value={values.label} onChange={set("label")} className={inputClass} />
        )}
      </FormField>
      {showDefault ? (
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={values.isDefault}
            onChange={set("isDefault")}
            className="size-4 accent-primary"
          />
          Use this address first
        </label>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-destructive sm:col-span-2">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3 sm:col-span-2">
        <Button type="submit" size="lg" className="h-12 px-7 text-sm tracking-[0.04em]" disabled={pending}>
          {pending ? "Saving…" : (submitLabel ?? "Save address")}
        </Button>
        {onCancel ? (
          <Button
            type="button"
            size="lg"
            variant="outline"
            className="h-12 px-7 text-sm tracking-[0.04em]"
            onClick={onCancel}
            disabled={pending}
          >
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
