"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useForm, useFormState, useWatch, type DefaultValues } from "react-hook-form";
import { toast } from "sonner";

import { emptyRecipientAddress } from "@/components/forms/address-fieldset";
import { FormActions } from "@/components/forms/form-actions";
import { FormErrorSummary } from "@/components/forms/form-error-summary";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { ROUTES } from "@/config/constants";
import { useIdempotencyKey } from "@/hooks/use-idempotency-key";
import { getZonedParts, zonedTimeToUtc } from "@/lib/datetime";
import { apiGet, apiSend, applyApiFieldErrors, getErrorMessage, isApiError } from "@/lib/http/client";
import { orderRelatedKeys, queryKeys } from "@/lib/query-keys";
import type { CustomerDetailDto, DuplicateCustomerMatch } from "@/modules/customers/customers.types";
import type { OrderDetailDto } from "@/modules/orders/orders.types";

import { AddressSection } from "./address-section";
import { CustomerSection, CustomerSummarySection } from "./customer-section";
import { DuplicateCustomerDialog } from "./duplicate-customer-dialog";
import { OrderDetailsSection } from "./order-details-section";
import {
  addressValuesFrom,
  buildOrderPatch,
  createOrderFormSchema,
  customerChoiceFromDetail,
  customerChoiceFromMatch,
  duplicateMatchesFromDetails,
  hasAddressDetails,
  mapOrderApiPath,
  orderToFormValues,
  phoneForInput,
  pricingChanged,
  sameAddressValues,
  shortageMessage,
  shortagesFromDetails,
  toCreateOrderPayload,
  totalsFromOrder,
  totalsFromQuote,
  type AddressFormValues,
  type CustomerChoice,
  type OrderFormApi,
  type OrderFormInput,
  type OrderFormOutput,
  type StockShortageView,
} from "./order-form-model";
import { OrderItemsSection } from "./order-items-section";
import { MobileTotal, OrderSummaryCard } from "./order-summary";
import { useOrderQuote } from "./use-order-quote";
import { useShopRuleDefaults } from "./use-shop-rule-defaults";

const ADDRESS_FIELD_LABELS: Record<string, string> = {
  name: "recipient name",
  phone: "phone",
  line1: "address line 1",
  line2: "address line 2",
  landmark: "landmark",
  city: "city",
  state: "state",
  pincode: "PIN code",
  country: "country",
};

/** Error-summary names (shipping and billing addresses share their field labels). */
const SUMMARY_LABELS: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(ADDRESS_FIELD_LABELS).flatMap(([field, label]) => [
      [`shippingAddress.${field}`, `Delivery ${label}`],
      [`billingAddress.${field}`, `Billing ${label}`],
    ]),
  ),
  "newCustomer.name": "Customer name",
  "newCustomer.phone": "Customer phone number",
  "newCustomer.email": "Customer email",
  "orderDiscount.value": "Discount",
  placedAt: "Order date",
};

export type OrderFormProps =
  { mode: "create"; initialCustomer?: CustomerDetailDto | null } | { mode: "edit"; order: OrderDetailDto };

/** 23:59 today in the business time zone, as an ISO instant. */
function endOfBusinessDay(timeZone: string): string {
  const today = getZonedParts(new Date(), timeZone);
  return zonedTimeToUtc(today.year, today.month, today.day, 23, 59, 0, timeZone).toISOString();
}

function createDefaults(
  shippingCharge: number,
  initialCustomer: CustomerDetailDto | null,
): DefaultValues<OrderFormInput> & { shippingAddress: AddressFormValues } {
  const customer = initialCustomer ? customerChoiceFromDetail(initialCustomer) : null;
  const savedAddress = initialCustomer?.addresses[0];
  const shippingAddress: AddressFormValues = savedAddress
    ? addressValuesFrom(savedAddress)
    : { ...emptyRecipientAddress(), name: customer?.name ?? "", phone: phoneForInput(customer?.phone) };
  return {
    customerMode: "existing",
    customer,
    newCustomer: { name: "", phone: "", email: "" },
    allowDuplicate: false,
    shippingAddress,
    billingSameAsShipping: true,
    billingAddress: emptyRecipientAddress(),
    saveAddress: !savedAddress,
    items: [],
    orderDiscount: { type: "NONE", value: undefined },
    // The shop rules' charge; it follows the rules (free from the free-shipping amount) until changed.
    shippingCharge,
    shippingChargeAuto: shippingCharge,
    codFee: 0,
    source: "WHATSAPP",
    paymentMode: undefined,
    placedAt: undefined,
    customerNotes: "",
    internalNotes: "",
    confirm: false,
  };
}

/**
 * The create / edit order form: customer, items, addresses, details and a live, server-calculated
 * summary. Create sends POST /orders with an Idempotency-Key; edit sends PATCH /orders/{id} with only
 * the changed fields.
 */
export function OrderForm(props: OrderFormProps) {
  const settings = useBusinessSettings();
  const router = useRouter();
  const queryClient = useQueryClient();
  const idempotency = useIdempotencyKey();
  const mode = props.mode;
  const order = props.mode === "edit" ? props.order : null;
  const initialCustomer = props.mode === "create" ? (props.initialCustomer ?? null) : null;

  const [setup] = React.useState(() => {
    const defaults =
      props.mode === "edit"
        ? orderToFormValues(props.order, emptyRecipientAddress())
        : createDefaults(settings.defaultShippingCharge, initialCustomer);
    return {
      defaults,
      schema: createOrderFormSchema({ mode, originalPlacedAt: order?.placedAt }),
      autofill: { customerId: initialCustomer?.id ?? null, address: defaults.shippingAddress },
      // Upper bound for the order-date picker: the end of today (stable between the server render and
      // hydration; the schema re-checks against the clock on submit).
      maxPlacedAt: endOfBusinessDay(settings.timeZone),
    };
  });

  const form = useForm<OrderFormInput, unknown, OrderFormOutput>({
    resolver: zodResolver(setup.schema),
    defaultValues: setup.defaults,
    mode: "onTouched",
  });
  const control = form.control;

  const [duplicateMatches, setDuplicateMatches] = React.useState<DuplicateCustomerMatch[] | null>(null);
  const [stockIssue, setStockIssue] = React.useState<StockShortageView[] | null>(null);
  const leaving = React.useRef(false);

  // ── Customer details (saved addresses) ──
  const customerMode = useWatch({ control, name: "customerMode" });
  const selectedCustomer = useWatch({ control, name: "customer" }) as CustomerChoice | null | undefined;
  const detailCustomerId = order
    ? order.customer.id
    : customerMode === "existing"
      ? (selectedCustomer?.id ?? null)
      : null;
  const customerDetail = useQuery({
    queryKey: queryKeys.customers.detail(detailCustomerId ?? "none"),
    queryFn: ({ signal }) => apiGet<CustomerDetailDto>(`/customers/${detailCustomerId}`, undefined, { signal }),
    enabled: detailCustomerId !== null,
  });
  const detail = detailCustomerId && customerDetail.data?.id === detailCustomerId ? customerDetail.data : undefined;
  useAddressAutofill(form, mode === "create", detailCustomerId, detail, setup.autofill);

  // ── Live totals ──
  const quote = useOrderQuote(control);
  const rules = useShopRuleDefaults(form, quote);
  const [items, orderDiscount, shippingCharge, paymentMode, codFee, confirm] = useWatch({
    control,
    name: ["items", "orderDiscount", "shippingCharge", "paymentMode", "codFee", "confirm"],
  });
  const editPricingChanged = order
    ? pricingChanged(order, { items, orderDiscount, shippingCharge, paymentMode, codFee })
    : true;
  const useSavedTotals = order !== null && !editPricingChanged;
  const totals = useSavedTotals ? totalsFromOrder(order) : quote.quote ? totalsFromQuote(quote.quote) : null;
  const totalsCurrent = useSavedTotals || quote.isCurrent;
  const lines = new Map((totals?.lines ?? []).map((line) => [line.variantId, line]));
  const variantIds = new Set((items ?? []).map((item) => item.variantId));
  const warnings = (quote.quote?.warnings ?? []).filter((warning) => variantIds.has(warning.variantId));

  // ── Leaving with unsaved changes ──
  const { isDirty } = useFormState({ control });
  React.useEffect(() => {
    if (!isDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  // ── Submit ──
  function handleSubmitError(error: unknown) {
    if (isApiError(error, "DUPLICATE_CUSTOMER")) {
      const matches = duplicateMatchesFromDetails(error.details);
      if (matches.length > 0) {
        setDuplicateMatches(matches);
        return;
      }
    }
    if (isApiError(error, "INSUFFICIENT_STOCK")) {
      const shortages = shortagesFromDetails(error.details);
      setStockIssue(shortages);
      const current = form.getValues("items");
      let focused = false;
      for (const shortage of shortages) {
        const index = current.findIndex((item) => item.variantId === shortage.variantId);
        if (index < 0) continue;
        form.setError(
          `items.${index}.quantity`,
          { type: "server", message: shortageMessage(shortage) },
          { shouldFocus: !focused },
        );
        focused = true;
      }
      toast.error("Not enough stock to confirm this order", {
        description: "Lower the quantities, or untick “Confirm now” to save it as pending.",
      });
      return;
    }
    if (isApiError(error, "IDEMPOTENCY_KEY_REUSED")) {
      idempotency.reset();
      const message = "This order may already have been saved. Check the orders list before trying again.";
      form.setError("root.server", { type: "server", message });
      toast.error(message);
      return;
    }
    if (isApiError(error, "BUSINESS_RULE_VIOLATION")) {
      markUnsellableLines(error.details);
      form.setError("root.server", { type: "server", message: error.message });
      toast.error(error.message);
      return;
    }
    if (applyApiFieldErrors(form, error, { mapPath: mapOrderApiPath })) {
      toast.error("Please check the highlighted fields.");
      return;
    }
    const message = getErrorMessage(error);
    form.setError("root.server", { type: "server", message });
    toast.error(message);
  }

  /** BUSINESS_RULE_VIOLATION for products that can no longer be sold lists them in `details.items`. */
  function markUnsellableLines(details: unknown) {
    const entries =
      typeof details === "object" && details !== null && Array.isArray((details as { items?: unknown }).items)
        ? ((details as { items: unknown[] }).items as { variantId?: unknown }[])
        : [];
    const current = form.getValues("items");
    for (const entry of entries) {
      const index = current.findIndex((item) => item.variantId === entry.variantId);
      if (index >= 0) {
        form.setError(`items.${index}.variantId`, {
          type: "server",
          message: "This product is no longer for sale. Remove it from the order.",
        });
      }
    }
  }

  async function submitCreate(values: OrderFormOutput) {
    try {
      const created = await apiSend<OrderDetailDto>("POST", "/orders", toCreateOrderPayload(values), {
        idempotencyKey: idempotency.key,
      });
      leaving.current = true;
      idempotency.reset();
      queryClient.setQueryData(queryKeys.orders.detail(created.id), created);
      for (const key of [
        queryKeys.orders.all(),
        queryKeys.inventory.all(),
        queryKeys.products.all(),
        queryKeys.customers.all(),
        ["dashboard"] as const,
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      toast.success(`Order ${created.orderNumber} created`, {
        description:
          created.status === "CONFIRMED"
            ? "It is confirmed and the items are reserved."
            : "Saved as pending. Confirm it when you are ready to reserve the stock.",
      });
      router.push(`${ROUTES.orders}/${created.id}`);
    } catch (error) {
      handleSubmitError(error);
    }
  }

  async function submitEdit(values: OrderFormOutput) {
    if (!order) return;
    const patch = buildOrderPatch(order, values);
    if (Object.keys(patch).length === 0) {
      toast.info("Nothing to save", { description: "You have not changed anything on this order." });
      return;
    }
    try {
      const updated = await apiSend<OrderDetailDto>("PATCH", `/orders/${order.id}`, patch);
      leaving.current = true;
      queryClient.setQueryData(queryKeys.orders.detail(order.id), updated);
      for (const key of [...orderRelatedKeys(order.id), queryKeys.customers.all()]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      toast.success(`Order ${updated.orderNumber} updated`);
      router.push(`${ROUTES.orders}/${order.id}`);
    } catch (error) {
      handleSubmitError(error);
    }
  }

  const submitValid = mode === "create" ? submitCreate : submitEdit;

  function onSubmit(event?: React.BaseSyntheticEvent) {
    setStockIssue(null);
    return form.handleSubmit(submitValid)(event);
  }

  function resolveDuplicate(choice: { useCustomer: DuplicateCustomerMatch } | { createAnyway: true }) {
    setDuplicateMatches(null);
    if ("useCustomer" in choice) {
      form.setValue("customerMode", "existing", { shouldDirty: true });
      form.setValue("customer", customerChoiceFromMatch(choice.useCustomer), { shouldDirty: true });
      form.setValue("allowDuplicate", false);
    } else {
      form.setValue("allowDuplicate", true);
    }
    void onSubmit();
  }

  const submitLabel = mode === "edit" ? "Save changes" : confirm ? "Create & confirm order" : "Create order";
  const pendingLabel = mode === "edit" ? "Saving…" : "Creating order…";
  const cancelHref = order ? `${ROUTES.orders}/${order.id}` : ROUTES.orders;
  const customerForAddress: CustomerChoice | null = order
    ? { ...order.customer }
    : customerMode === "existing"
      ? (selectedCustomer ?? null)
      : null;

  return (
    <>
      <form
        onSubmit={onSubmit}
        noValidate
        className="flex flex-col gap-6"
        aria-label={mode === "edit" ? "Edit order" : "Create order"}
      >
        <FormErrorSummary control={control} fieldLabels={SUMMARY_LABELS} />
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="flex min-w-0 flex-col gap-6">
            {order ? <CustomerSummarySection customer={{ ...order.customer }} /> : <CustomerSection form={form} />}
            <OrderItemsSection form={form} lines={lines} linesCurrent={totalsCurrent} />
            <AddressSection
              form={form}
              mode={mode}
              savedAddresses={detail?.addresses ?? []}
              savedAddressesLoading={detailCustomerId !== null && customerDetail.isPending}
              savedAddressesError={detailCustomerId !== null && !detail && customerDetail.isError}
              onRetrySavedAddresses={() => void customerDetail.refetch()}
              customer={customerForAddress}
            />
            <OrderDetailsSection
              form={form}
              mode={mode}
              maxPlacedAt={setup.maxPlacedAt}
              rules={rules}
              savedOrder={order ? { paymentMode: order.paymentMode, codFee: order.codFee } : null}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-20">
            <OrderSummaryCard
              form={form}
              mode={mode}
              rules={rules}
              totals={totals}
              totalsCurrent={totalsCurrent}
              blocked={quote.request.blocked}
              isUpdating={!useSavedTotals && quote.isUpdating}
              quoteError={useSavedTotals ? null : quote.error}
              onRetryQuote={quote.retry}
              warnings={warnings}
              saved={
                order
                  ? { grandTotal: order.grandTotal, amountPaid: order.amountPaid, pricingChanged: editPricingChanged }
                  : undefined
              }
              stockIssue={stockIssue}
              actions={
                <FormActions
                  control={control}
                  submitLabel={submitLabel}
                  pendingLabel={pendingLabel}
                  cancelHref={cancelHref}
                  className="hidden border-t pt-4 lg:flex"
                />
              }
            />
          </div>
        </div>
        <FormActions
          control={control}
          submitLabel={submitLabel}
          pendingLabel={pendingLabel}
          cancelHref={cancelHref}
          sticky
          className="lg:hidden"
        >
          <MobileTotal totals={quote.request.blocked === "no_items" ? null : totals} current={totalsCurrent} />
        </FormActions>
      </form>

      {mode === "create" ? (
        <DuplicateCustomerDialog
          matches={duplicateMatches}
          entered={{
            name: form.getValues("newCustomer.name") ?? "",
            phone: form.getValues("newCustomer.phone") ?? "",
            email: form.getValues("newCustomer.email") ?? "",
          }}
          onUseCustomer={(match) => resolveDuplicate({ useCustomer: match })}
          onCreateAnyway={() => resolveDuplicate({ createAnyway: true })}
          onClose={() => setDuplicateMatches(null)}
        />
      ) : null}
    </>
  );
}

/**
 * Create mode: when the chosen customer changes, fill the delivery address with their default saved
 * address (or their name and phone) — but only while the address is still empty or exactly what was
 * filled in automatically before, so nothing the admin typed is overwritten.
 */
function useAddressAutofill(
  form: OrderFormApi,
  enabled: boolean,
  customerId: string | null,
  detail: CustomerDetailDto | undefined,
  initial: { customerId: string | null; address: AddressFormValues },
) {
  const last = React.useRef(initial);
  React.useEffect(() => {
    if (!enabled) return;
    if (customerId !== null && !detail) return; // details still loading (or failed): leave the address alone
    const targetId = detail?.id ?? null;
    if (last.current.customerId === targetId) return;
    const current = form.getValues("shippingAddress");
    const replaceable = !hasAddressDetails(current) || sameAddressValues(current, last.current.address);
    if (!replaceable) {
      last.current = { customerId: targetId, address: last.current.address };
      return;
    }
    const saved = detail?.addresses[0];
    const next: AddressFormValues = saved
      ? addressValuesFrom(saved)
      : { ...emptyRecipientAddress(), name: detail?.name ?? "", phone: phoneForInput(detail?.phone) };
    form.setValue("shippingAddress", next, {
      shouldDirty: true,
      shouldValidate: form.getFieldState("shippingAddress").invalid,
    });
    form.setValue("saveAddress", !saved);
    last.current = { customerId: targetId, address: next };
  }, [enabled, customerId, detail, form]);
}
