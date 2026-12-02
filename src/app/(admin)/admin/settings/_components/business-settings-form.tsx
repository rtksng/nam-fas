"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import * as React from "react";
import { useController, useForm, useFormState, useWatch, type Control } from "react-hook-form";
import { toast } from "sonner";

import { AddressFieldset } from "@/components/forms/address-fieldset";
import { FormSwitchField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextField } from "@/components/forms/text-field";
import type { BusinessSettings } from "@/components/providers/settings-provider";
import { DateTimeText } from "@/components/shared/date-time-text";
import { SectionCard } from "@/components/shared/section-card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { UpdateSettingsInput } from "@/modules/settings/settings.schemas";

import { LogoField } from "./logo-field";
import { ParcelSection } from "./parcel-section";
import { ShopRulesSection } from "./shop-rules-section";
import {
  buildSettingsPatch,
  financialYearOf,
  gstinState,
  invoiceNumberExample,
  isBlankAddress,
  LOW_STOCK_THRESHOLD_MAX,
  settingsErrorPath,
  settingsFormSchema,
  type SettingsFormOutput,
  type SettingsFormValues,
  settingsToFormValues,
} from "./settings-form-model";
import { TimeZoneField } from "./time-zone-field";

type SettingsControl = Control<SettingsFormValues, unknown, SettingsFormOutput>;

const toUpper = (value: string) => value.toUpperCase();

export interface BusinessSettingsFormProps {
  /** The saved settings the form starts from; PATCH sends only what differs from them. */
  settings: BusinessSettings;
  /** Today in the business time zone (invoice number example, time zone offsets). */
  today: string;
}

/**
 * Business profile, addresses, tax & invoices, shop rules and defaults in one form with a sticky save bar. Saving
 * sends only the changed fields and refreshes the shared settings cache, so the sidebar (name, logo)
 * and date formatting update at once.
 */
export function BusinessSettingsForm({ settings, today }: BusinessSettingsFormProps) {
  const queryClient = useQueryClient();
  const [defaultValues] = React.useState(() => settingsToFormValues(settings));
  const form = useForm<SettingsFormValues, unknown, SettingsFormOutput>({
    resolver: zodResolver(settingsFormSchema),
    defaultValues,
    mode: "onTouched",
  });
  const { isDirty } = useFormState({ control: form.control });
  const [uploading, setUploading] = React.useState(false);

  const mutation = useMutation({
    mutationFn: (patch: UpdateSettingsInput) => apiSend<BusinessSettings>("PATCH", "/settings", patch),
    onSuccess: (updated) => {
      // The shared settings query feeds the sidebar, currency and date formatting everywhere.
      queryClient.setQueryData(queryKeys.settings(), updated);
      // Figures that depend on the time zone or the default low-stock threshold.
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.products.all() });
      // Order totals previews use the shop rules (shipping charge, free shipping, COD fee).
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all() });
      toast.success("Settings saved");
    },
  });

  // Warn before leaving the page (reload, close, typed URL) with unsaved changes.
  React.useEffect(() => {
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  const onSubmit = form.handleSubmit(async (output) => {
    const patch = buildSettingsPatch(settings, output);
    if (Object.keys(patch).length === 0) {
      toast.info("Nothing to save — your settings are unchanged.");
      form.reset(form.getValues());
      return;
    }
    try {
      await mutation.mutateAsync(patch);
    } catch (error) {
      const applied = applyApiFieldErrors(form, error, {
        mapPath: (path) => settingsErrorPath(path, output.pickupSameAsBusiness),
      });
      if (!applied) toast.error(getErrorMessage(error, "The settings could not be saved. Please try again."));
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6" aria-label="Business settings">
      <FormErrorSummary
        control={form.control}
        fieldLabels={{
          "businessAddress.line1": "Business address line 1",
          "businessAddress.city": "Business address city",
          "businessAddress.state": "Business address state",
          "businessAddress.pincode": "Business address PIN code",
          "businessAddress.country": "Business address country",
          "pickupAddress.line1": "Pickup address line 1",
          "pickupAddress.city": "Pickup address city",
          "pickupAddress.state": "Pickup address state",
          "pickupAddress.pincode": "Pickup address PIN code",
          "pickupAddress.country": "Pickup address country",
        }}
      />

      <SectionCard id="profile" title="Business profile" description="Your shop's name, logo and contact details.">
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <FormTextField
            control={form.control}
            name="shopName"
            label="Shop name"
            required
            maxLength={120}
            autoComplete="organization"
            description="Shown in the sidebar and printed on invoices, packing slips and shipping labels."
            className="sm:col-span-2"
          />
          <LogoField
            control={form.control}
            savedLogoKey={settings.logoKey}
            savedLogoUrl={settings.logoUrl}
            shopName={settings.shopName}
            onUploadingChange={setUploading}
          />
          <FormTextField
            control={form.control}
            name="businessEmail"
            label="Business email"
            type="email"
            inputMode="email"
            autoComplete="email"
            optional
            maxLength={254}
            description="Printed on invoices."
            className="sm:col-span-2"
          />
          <FormTextField
            control={form.control}
            name="businessPhone"
            label="Phone number"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            optional
            maxLength={20}
            placeholder="10-digit mobile number"
            description="Printed on invoices and packing slips; couriers call it for pickups."
          />
          <FormTextField
            control={form.control}
            name="whatsappNumber"
            label="WhatsApp number"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            optional
            maxLength={20}
            placeholder="10-digit mobile number"
            description="The number customers message you on."
          />
        </div>
      </SectionCard>

      <SectionCard id="addresses" title="Addresses" description="Leave an address empty if you don't need it yet.">
        <div className="flex flex-col gap-6">
          <AddressFieldset
            control={form.control}
            namePrefix="businessAddress"
            legend="Business address"
            description="Printed on your invoices as the seller's address."
            withRecipient={false}
          />
          <Separator />
          <PickupAddressFields control={form.control} />
        </div>
      </SectionCard>

      <ParcelSection control={form.control} />

      <SectionCard id="tax" title="Tax & invoices" description="GST registration and how your invoices are numbered.">
        <TaxFields control={form.control} today={today} />
      </SectionCard>

      <ShopRulesSection control={form.control} />

      <SectionCard id="defaults" title="Defaults" description="Used for stock alerts and dates.">
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="settings-currency">Currency</FieldLabel>
            <Input
              id="settings-currency"
              value="INR — Indian rupee (₹)"
              readOnly
              aria-describedby="settings-currency-description"
              className="bg-muted/40 text-foreground"
            />
            <FieldDescription id="settings-currency-description">
              All prices and amounts are in Indian rupees. This cannot be changed.
            </FieldDescription>
          </Field>
          <FormNumberField
            control={form.control}
            name="defaultLowStockThreshold"
            label="Default low-stock threshold"
            required
            suffix="units"
            requiredMessage="Enter the number of units."
            placeholder={`0 – ${LOW_STOCK_THRESHOLD_MAX.toLocaleString("en-IN")}`}
            description="An item counts as low on stock when this many units or fewer are available. A product can set its own threshold instead."
          />
          <TimeZoneField
            control={form.control}
            today={today}
            description="Dates and times are shown in this time zone, and it decides which day an order belongs to in reports. Most shops in India use Asia/Kolkata."
          />
        </div>
      </SectionCard>

      <FormActions
        control={form.control}
        isPending={mutation.isPending}
        className="sticky bottom-3 z-10 rounded-xl border bg-background/95 px-4 py-3 shadow-md backdrop-blur-sm"
        submitLabel="Save changes"
        pendingLabel="Saving…"
        disabled={!isDirty || uploading}
        onCancel={isDirty ? () => form.reset() : undefined}
        cancelLabel="Discard changes"
      >
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {uploading ? (
            "Uploading the logo…"
          ) : isDirty ? (
            <span className="font-medium text-foreground">You have unsaved changes.</span>
          ) : settings.updatedAt ? (
            <>
              All changes saved · last updated <DateTimeText value={settings.updatedAt} />
            </>
          ) : (
            "Nothing changed yet."
          )}
        </p>
      </FormActions>
    </form>
  );
}

/** "Same as business address" helper; unticking pre-fills the pickup fields with the business address. */
function PickupAddressFields({ control }: { control: SettingsControl }) {
  // Destructured: the compiler treats an object whose `ref` is passed on as a ref (react-hooks/refs).
  const {
    field: { ref: sameRef, value: sameAsBusiness, onChange: setSameAsBusiness, onBlur: onSameBlur },
  } = useController({ control, name: "pickupSameAsBusiness" });
  const {
    field: { value: pickupAddress, onChange: setPickupAddress },
  } = useController({ control, name: "pickupAddress" });
  const businessAddress = useWatch({ control, name: "businessAddress" });
  const checkboxId = React.useId();
  const hintId = `${checkboxId}-hint`;

  return (
    <FieldSet className="gap-4">
      <FieldLegend>Pickup address</FieldLegend>
      <FieldDescription className="-mt-2">
        Where couriers collect your parcels; used for courier bookings and shipping labels.
      </FieldDescription>
      <div className="flex items-start gap-3">
        <Checkbox
          id={checkboxId}
          ref={sameRef}
          checked={sameAsBusiness}
          aria-describedby={hintId}
          onBlur={onSameBlur}
          onCheckedChange={(checked) => {
            const same = checked === true;
            if (!same && isBlankAddress(pickupAddress)) setPickupAddress({ ...businessAddress });
            setSameAsBusiness(same);
          }}
          className="mt-0.5"
        />
        <div className="flex flex-col gap-0.5 text-sm">
          <label htmlFor={checkboxId} className="font-medium text-foreground">
            Same as business address
          </label>
          <p id={hintId} className="text-muted-foreground">
            Untick to enter a different place, such as a warehouse.
          </p>
        </div>
      </div>
      {sameAsBusiness ? null : <AddressFieldset control={control} namePrefix="pickupAddress" withRecipient={false} />}
    </FieldSet>
  );
}

/** GST registration (with a plain-words explanation), GSTIN and the invoice prefix with a live example. */
function TaxFields({ control, today }: { control: SettingsControl; today: string }) {
  const gstRegistered = useWatch({ control, name: "gstRegistered" });
  const gstin = useWatch({ control, name: "gstin" });
  const businessState = useWatch({ control, name: "businessAddress.state" });
  const prefix = useWatch({ control, name: "invoicePrefix" });
  const example = invoiceNumberExample(prefix ?? "", today);
  const financialYear = financialYearOf(today);
  const registeredState = gstinState(gstin ?? "");
  const stateMismatch =
    registeredState && businessState && registeredState.name.toLowerCase() !== businessState.trim().toLowerCase();

  return (
    <div className="flex flex-col gap-5">
      <FormSwitchField
        control={control}
        name="gstRegistered"
        label="GST registered"
        description="Turn this on only if your business has a GST registration (GSTIN)."
      />
      <div className="flex gap-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">
        <Info className="mt-0.5 size-4 shrink-0 text-sky-700" aria-hidden="true" />
        <div className="flex flex-col gap-1.5">
          <p className="font-medium">What GST registration changes</p>
          <ul className="flex list-disc flex-col gap-1 pl-4">
            <li>
              Your prices stay the same: they already include GST. For every new order, the GST contained in the price
              is worked out for you.
            </li>
            <li>
              Invoices become <strong>tax invoices</strong> that show your GSTIN and split the tax into CGST + SGST for
              customers in your state, or IGST for customers in other states.
            </li>
            <li>
              When it is off, no GST is worked out and invoices are plain invoices. Orders already placed keep the GST
              treatment they were created with.
            </li>
          </ul>
        </div>
      </div>
      <FormTextField
        control={control}
        name="gstin"
        label="GSTIN"
        required={gstRegistered}
        maxLength={15}
        autoComplete="off"
        placeholder="e.g. 27ABCDE1234F1Z5"
        transform={toUpper}
        inputClassName="font-mono uppercase sm:max-w-72"
        description={
          <>
            {registeredState ? (
              <>
                Registered in {registeredState.name} (state code {registeredState.code}).
                {stateMismatch ? ` Your business address is in ${businessState} — check that both are right.` : null}
              </>
            ) : (
              "15 characters. The first two digits are your state code."
            )}
            {gstRegistered
              ? null
              : " Not needed while GST registration is off. If you were registered, keep it: invoices of orders placed with GST still show it, and plain invoices do not."}
          </>
        }
      />
      <FormTextField
        control={control}
        name="invoicePrefix"
        label="Invoice prefix"
        required
        maxLength={5}
        autoComplete="off"
        transform={toUpper}
        inputClassName="font-mono uppercase sm:max-w-40"
        description={
          example ? (
            <>
              1–5 letters or digits. Invoices will be numbered like{" "}
              <span className="font-mono font-medium text-foreground">{example}</span> — prefix / financial year{" "}
              {financialYear.label} / running number, starting again every 1 April. Changes apply to new invoices only.
            </>
          ) : (
            "1–5 letters or digits, for example INV."
          )
        }
      />
    </div>
  );
}
