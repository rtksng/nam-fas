"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Search, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { useController, useWatch } from "react-hook-form";

import { controlA11yProps, FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { FormTextField } from "@/components/forms/text-field";
import { AsyncCombobox } from "@/components/shared/async-combobox";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { apiGet, apiGetPage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { formatPhone, normalizePhone } from "@/lib/validation/phone";
import type { CustomerListItemDto, DuplicateCustomerMatch } from "@/modules/customers/customers.types";

import { customerChoiceFromMatch, type CustomerChoice, type OrderFormApi } from "./order-form-model";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toChoice(customer: CustomerListItemDto): CustomerChoice {
  return {
    id: customer.id,
    name: customer.name,
    phone: customer.phone,
    email: customer.email,
    orderCount: customer.orderCount,
  };
}

function orderCountText(count: number | undefined): string | null {
  if (count === undefined) return null;
  if (count === 0) return "No orders yet";
  return count === 1 ? "1 order" : `${count} orders`;
}

/** Picks an existing customer for the order, or switches to the new-customer fields. */
export function CustomerSection({ form }: { form: OrderFormApi }) {
  const mode = useWatch({ control: form.control, name: "customerMode" });

  function switchMode(next: "existing" | "new") {
    form.setValue("customerMode", next, { shouldDirty: true });
    if (next === "new") {
      form.setValue("customer", null, { shouldDirty: true });
      form.clearErrors("customer");
    } else {
      form.setValue("allowDuplicate", false);
      form.clearErrors("newCustomer");
    }
  }

  return (
    <SectionCard
      id="order-customer"
      title="Customer"
      description={
        mode === "existing"
          ? "Find the customer by name, phone number or email."
          : "Enter the details of a customer who has not ordered before."
      }
      actions={
        mode === "existing" ? (
          <Button type="button" variant="outline" size="sm" onClick={() => switchMode("new")}>
            <UserPlus aria-hidden="true" />
            New customer
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => switchMode("existing")}>
            <Search aria-hidden="true" />
            Find existing
          </Button>
        )
      }
    >
      {mode === "existing" ? <ExistingCustomerField form={form} /> : <NewCustomerFields form={form} />}
    </SectionCard>
  );
}

function ExistingCustomerField({ form }: { form: OrderFormApi }) {
  const {
    field: { ref: fieldRef, value: fieldValue, onChange: fieldOnChange },
    fieldState,
  } = useController({ control: form.control, name: "customer" });
  const ids = getFieldIds("customer");
  const error = fieldState.error?.message;
  const customer = (fieldValue ?? null) as CustomerChoice | null;
  const a11y = controlA11yProps(ids, { invalid: Boolean(error), hasDescription: false, required: true });
  const count = orderCountText(customer?.orderCount);

  return (
    <div className="flex flex-col gap-3">
      <FieldFrame control={form.control} name="customer" ids={ids} label="Customer" error={error} required>
        {/* Give React Hook Form the picker button so a failed submit can focus it. */}
        <div ref={(node) => fieldRef(node?.querySelector<HTMLButtonElement>("button[role=combobox]") ?? null)}>
          <AsyncCombobox<CustomerChoice>
            id={ids.id}
            value={customer}
            onChange={(next) => {
              fieldOnChange(next);
              if (next) form.clearErrors("customer");
            }}
            queryKey={(search) => [...queryKeys.customers.all(), "order-picker", search]}
            fetchOptions={async (search, signal) => {
              const page = await apiGetPage<CustomerListItemDto>(
                "/customers",
                { search, pageSize: 10, sort: "last_order_desc" },
                { signal },
              );
              return page.data.map(toChoice);
            }}
            getOptionKey={(option) => option.id}
            renderOption={(option) => <CustomerOption customer={option} />}
            renderValue={(option) => (
              <span>
                <span className="font-medium">{option.name}</span>
                <span className="text-muted-foreground"> · {formatPhone(option.phone)}</span>
              </span>
            )}
            placeholder="Search by name, phone or email"
            searchPlaceholder="Type a name, phone number or email…"
            emptyMessage="No customer found. Use “New customer” to add them."
            clearable
            invalid={Boolean(error)}
            aria-describedby={a11y["aria-describedby"]}
            contentClassName="sm:min-w-96"
          />
        </div>
      </FieldFrame>
      {customer ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {customer.email ? <span className="break-all">{customer.email}</span> : null}
          {count ? <span>{count}</span> : null}
          <Link
            href={`${ROUTES.customers}/${customer.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            View customer
            <ExternalLink className="size-3.5" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function CustomerOption({ customer }: { customer: CustomerChoice }) {
  const count = orderCountText(customer.orderCount);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium break-words">{customer.name}</span>
        <span className="text-xs wrap-anywhere text-muted-foreground">
          {formatPhone(customer.phone)}
          {customer.email ? ` · ${customer.email}` : ""}
        </span>
      </div>
      {count ? <span className="shrink-0 text-xs text-muted-foreground">{count}</span> : null}
    </div>
  );
}

function NewCustomerFields({ form }: { form: OrderFormApi }) {
  useMirrorCustomerToRecipient(form);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
        <FormTextField
          control={form.control}
          name="newCustomer.name"
          label="Full name"
          required
          autoComplete="off"
          maxLength={120}
        />
        <FormTextField
          control={form.control}
          name="newCustomer.phone"
          label="Phone number"
          required
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder="10-digit mobile number"
          maxLength={20}
        />
        <FormTextField
          control={form.control}
          name="newCustomer.email"
          label="Email"
          optional
          type="email"
          autoComplete="off"
          maxLength={254}
          className="sm:col-span-2"
        />
      </div>
      <DuplicateCustomerHint form={form} />
    </div>
  );
}

/**
 * While the delivery recipient still matches what was copied from the new customer's name and phone,
 * keep copying — so a typical order needs the name and number typed once.
 */
function useMirrorCustomerToRecipient(form: OrderFormApi) {
  const [name, phone] = useWatch({ control: form.control, name: ["newCustomer.name", "newCustomer.phone"] });
  const mirrored = React.useRef<{ name: string; phone: string } | null>(null);

  React.useEffect(() => {
    const previous = mirrored.current ?? { name: "", phone: "" };
    const recipient = form.getValues("shippingAddress");
    const copy = (
      path: "shippingAddress.name" | "shippingAddress.phone",
      current: string,
      before: string,
      next: string,
    ) => {
      if (current.trim() !== before.trim() || current === next) return;
      form.setValue(path, next, { shouldDirty: true, shouldValidate: Boolean(form.getFieldState(path).error) });
    };
    copy("shippingAddress.name", recipient.name ?? "", previous.name, name ?? "");
    copy("shippingAddress.phone", recipient.phone ?? "", previous.phone, phone ?? "");
    mirrored.current = { name: name ?? "", phone: phone ?? "" };
  }, [form, name, phone]);
}

/** Warns while typing when the phone number or email already belongs to a customer. */
function DuplicateCustomerHint({ form }: { form: OrderFormApi }) {
  const [phone, email] = useWatch({ control: form.control, name: ["newCustomer.phone", "newCustomer.email"] });
  const normalizedPhone = normalizePhone(phone) ?? "";
  const trimmedEmail = (email ?? "").trim().toLowerCase();
  const validEmail = EMAIL_PATTERN.test(trimmedEmail) ? trimmedEmail : "";
  const key = useDebouncedValue(`${normalizedPhone}|${validEmail}`, 400);
  const [lookupPhone = "", lookupEmail = ""] = key.split("|");

  const duplicates = useQuery({
    queryKey: [...queryKeys.customers.all(), "duplicates", key],
    queryFn: ({ signal }) =>
      apiGet<DuplicateCustomerMatch[]>(
        "/customers/duplicates",
        { phone: lookupPhone || undefined, email: lookupEmail || undefined },
        { signal },
      ),
    enabled: Boolean(lookupPhone || lookupEmail),
    staleTime: 30_000,
  });

  const matches = lookupPhone || lookupEmail ? (duplicates.data ?? []) : [];
  if (matches.length === 0) return null;

  function pickCustomer(match: DuplicateCustomerMatch) {
    form.setValue("customerMode", "existing", { shouldDirty: true });
    form.setValue("customer", customerChoiceFromMatch(match), { shouldDirty: true });
    form.setValue("allowDuplicate", false);
    form.clearErrors(["customer", "newCustomer"]);
  }

  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
    >
      <p className="flex items-center gap-2 font-medium">
        <Users className="size-4 shrink-0" aria-hidden="true" />
        {matches.length === 1 ? "This customer may already exist" : "These customers may already exist"}
      </p>
      <ul className="flex flex-col gap-2">
        {matches.map((match) => (
          <li key={match.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">
              <span className="font-medium">{match.name}</span> · {formatPhone(match.phone)}
              {match.email ? ` · ${match.email}` : ""}
              <span className="text-amber-800/80">
                {" "}
                (same {match.matchedOn.includes("phone") ? "phone number" : "email"})
              </span>
            </span>
            <Button type="button" size="sm" variant="outline" className="bg-white" onClick={() => pickCustomer(match)}>
              Use this customer
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Edit mode: the customer of an existing order cannot be changed. */
export function CustomerSummarySection({ customer }: { customer: CustomerChoice }) {
  return (
    <SectionCard
      id="order-customer"
      title="Customer"
      description="The customer of an existing order cannot be changed. Create a new order for a different customer."
    >
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-foreground">{customer.name}</span>
        <span className="text-muted-foreground">
          {formatPhone(customer.phone)}
          {customer.email ? ` · ${customer.email}` : ""}
        </span>
        <Link
          href={`${ROUTES.customers}/${customer.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1 inline-flex w-fit items-center gap-1 text-primary underline-offset-4 hover:underline"
        >
          View customer
          <ExternalLink className="size-3.5" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </Link>
      </div>
    </SectionCard>
  );
}
