/**
 * Customer form helpers (pure, client-safe): duplicate-customer errors, form defaults and the API bodies
 * for creating/updating customers and their addresses. Validation itself comes from the module schemas
 * (customers.schemas.ts); these helpers only shape values.
 */
import { emptyRecipientAddress } from "@/components/forms/address-fieldset";
import { isApiError } from "@/lib/http/client";
import { formatPhone } from "@/lib/validation/phone";
import type {
  CreateCustomer,
  CreateCustomerAddress,
  CreateCustomerAddressInput,
  CreateCustomerInput,
  UpdateCustomer,
  UpdateCustomerAddressInput,
  UpdateCustomerInput,
} from "@/modules/customers/customers.schemas";
import type {
  CustomerAddressDto,
  CustomerDetailDto,
  DuplicateCustomerMatch,
} from "@/modules/customers/customers.types";

// ───────────── Duplicates ─────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDuplicateMatch(value: unknown): value is DuplicateCustomerMatch {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.phone === "string" &&
    (value.email === null || typeof value.email === "string") &&
    Array.isArray(value.matchedOn)
  );
}

/** The existing customers from a 409 DUPLICATE_CUSTOMER error, or null for any other error. */
export function getDuplicateMatches(error: unknown): DuplicateCustomerMatch[] | null {
  if (!isApiError(error, "DUPLICATE_CUSTOMER")) return null;
  const matches = isRecord(error.details) ? error.details.matches : undefined;
  return Array.isArray(matches) ? matches.filter(isDuplicateMatch) : [];
}

/** "Same phone number", "Same email" or "Same phone number and email". */
export function describeMatchedOn(match: Pick<DuplicateCustomerMatch, "matchedOn">): string {
  const phone = match.matchedOn.includes("phone");
  const email = match.matchedOn.includes("email");
  if (phone && email) return "Same phone number and email";
  if (phone) return "Same phone number";
  if (email) return "Same email";
  return "Similar details";
}

// ───────────── Customers ─────────────

export function emptyCustomerValues(): CreateCustomerInput {
  return { name: "", phone: "", email: "", notes: "", address: null };
}

/** First address for the "Add customer" form, prefilled with the customer's own name and phone. */
export function newCustomerAddress(name: string, phone: string): NonNullable<CreateCustomerInput["address"]> {
  return { ...emptyRecipientAddress(), label: "", name: name.trim(), phone: phone.trim() };
}

/** POST /customers body from the parsed form values. */
export function toCreateCustomerBody(values: CreateCustomer, allowDuplicate: boolean): CreateCustomerInput {
  const body: CreateCustomerInput = { name: values.name, phone: values.phone };
  if (values.email) body.email = values.email;
  if (values.notes) body.notes = values.notes;
  if (values.address) body.address = values.address;
  if (allowDuplicate) body.allowDuplicate = true;
  return body;
}

/** Edit form values for a stored customer (empty strings for missing email/notes). */
export function customerEditValues(
  customer: Pick<CustomerDetailDto, "name" | "phone" | "email" | "notes">,
): UpdateCustomerInput {
  return {
    name: customer.name,
    phone: formatPhone(customer.phone),
    email: customer.email ?? "",
    notes: customer.notes ?? "",
  };
}

/** PATCH /customers/{id} body: every field (the server ignores unchanged ones); email/notes `null` = clear. */
export function toUpdateCustomerBody(values: UpdateCustomer, allowDuplicate: boolean): UpdateCustomerInput {
  const body: UpdateCustomerInput = {
    name: values.name,
    phone: values.phone,
    email: values.email ?? null,
    notes: values.notes ?? null,
  };
  if (allowDuplicate) body.allowDuplicate = true;
  return body;
}

// ───────────── Addresses ─────────────

export interface AddressFormValues {
  address: CreateCustomerAddressInput;
}

/** Address dialog values: a stored address, or an empty one prefilled with the customer's name and phone. */
export function addressFormValues(
  address: CustomerAddressDto | null,
  customer: Pick<CustomerDetailDto, "name" | "phone">,
  options: { makeDefault?: boolean } = {},
): AddressFormValues {
  if (!address) {
    return {
      address: {
        ...emptyRecipientAddress(),
        label: "",
        name: customer.name,
        phone: formatPhone(customer.phone),
        isDefault: options.makeDefault ?? false,
      },
    };
  }
  return {
    address: {
      label: address.label ?? "",
      name: address.name,
      phone: formatPhone(address.phone),
      line1: address.line1,
      line2: address.line2 ?? "",
      landmark: address.landmark ?? "",
      city: address.city,
      state: address.state,
      pincode: address.pincode,
      country: address.country,
      isDefault: address.isDefault,
    },
  };
}

/** POST /customers/{id}/addresses body (`isDefault` only when asked for). */
export function toCreateAddressBody(values: CreateCustomerAddress): CreateCustomerAddressInput {
  const { isDefault, ...address } = values;
  return isDefault ? { ...address, isDefault: true } : address;
}

/**
 * PATCH /customers/{id}/addresses/{addressId} body: all fields, with emptied optional fields sent as
 * `null` so they are cleared. `isDefault` is only sent to make the address the default (the default
 * address cannot be "un-defaulted"; another address must become the default instead).
 */
export function toUpdateAddressBody(values: CreateCustomerAddress, wasDefault: boolean): UpdateCustomerAddressInput {
  const body: UpdateCustomerAddressInput = {
    label: values.label ?? null,
    name: values.name,
    phone: values.phone,
    line1: values.line1,
    line2: values.line2 ?? null,
    landmark: values.landmark ?? null,
    city: values.city,
    state: values.state,
    pincode: values.pincode,
    country: values.country,
  };
  if (values.isDefault && !wasDefault) body.isDefault = true;
  return body;
}

/** Maps API issue paths of an address body ("pincode") to the dialog's field names ("address.pincode"). */
export function mapAddressIssuePath(path: string): string | null {
  if (!path) return null;
  return path.startsWith("address.") ? path : `address.${path}`;
}
